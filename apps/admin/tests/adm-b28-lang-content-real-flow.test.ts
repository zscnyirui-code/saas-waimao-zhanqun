// Batch 28, lane C: a published zh-TW site shows Traditional Chinese, and the content hub tells the truth about an
// article whose page was deleted. Real handlers, real migrations (PGlite), real publish and storefront worker.
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { createExtendedPgRepositories, createPgDatabaseRepositories } from '@platform/db-repositories'
import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Db } from '../../../packages/db/src/client.ts'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createPlatformBackendRuntime } from '../../../packages/orchestration/src/index.ts'
import { createStorefrontWorker } from '../../storefront-worker/src/index.ts'
import { POST as marketing } from '../src/app/api/r3/marketing/route'
import { publishReleaseAction } from '../src/app/editor/actions'
import ContentHubPage from '../src/app/marketing/content-hub/page'
import { publishLanguagesAction } from '../src/app/site/languages/actions'
import SiteLanguagesPage from '../src/app/site/languages/page'
import { deleteSitePage } from '../src/server/editor-lifecycle'
import { configureStorefrontPublishTarget } from '../src/server/editor-publish'
import { saveInquiryDesigner } from '../src/server/inquiry-form-designer'
import { getDefaultStorefrontPublishBundle } from '../src/server/merchant-site-compile'
import { generateOnboardingDraft } from '../src/server/onboarding-generate'
import { loadHomeDraft } from '../src/server/pages'
import { loadSiteTranslation, savePageTranslation, setSecondLocale } from '../src/server/site-translation'
import { setWebChatEnabled } from '../src/server/web-chat-pg'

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
const SIMPLIFIED =
  /[联询绍盘称邮预购数规备国区电话讯价报应资产发条隐权举页网认证类关单个请输选择删们为这东车书务专业图复键经营厂质没无写项线观点击获浏览应显设计时间种确认败试势实际标签题详细内够则说读问须让给还过进开闭阅贵园员户账码机构传样库测术终级结论组织议办货运达仓储装协变转载录历记忆处审联络软硬]/g

type Seller = { tenantId: string; userId: string; viewerId: string; siteId: string; host: string }

let fx: TestDb
let db: Db
let root = ''
let stepMs = Date.parse('2026-12-20T10:00:00.000Z')
let worker: ReturnType<typeof createStorefrontWorker>
let runtime: ReturnType<typeof createPlatformBackendRuntime>
let A: Seller
let B: Seller

const sql = <T = Record<string, unknown>>(text: string, params: unknown[] = []) =>
  fx.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query<T>(text, params)).rows
  })
const owner = (s: Seller) => ({ tenantId: s.tenantId, userId: s.userId })
const viewer = (s: Seller) => ({ tenantId: s.tenantId, userId: s.viewerId })

async function seller(slug: string, locales = ['en']): Promise<Seller> {
  const s = { tenantId: randomUUID(), userId: randomUUID(), viewerId: randomUUID(), siteId: randomUUID(), host: '' }
  s.host = runtime.siteEngine.allocatePlatformSubdomain(s.tenantId, slug)
  await sql(
    `INSERT INTO tenant(id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
     VALUES ($1, $2, 'Birch Lighting', '樺木照明', 'MY', 'lighting', '1.0', 'ACTIVE')`,
    [s.tenantId, slug],
  )
  for (const [id, role] of [
    [s.userId, 'OWNER'],
    [s.viewerId, 'VIEWER'],
  ]) {
    await sql('INSERT INTO user_account(id, email, display_name) VALUES ($1, $2, $3)', [id, `${id}@birch.test`, role])
    await sql("INSERT INTO membership(tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')", [s.tenantId, id, role])
  }
  await sql("INSERT INTO site(id, tenant_id, default_locale, locales) VALUES ($1, $2, 'en', $3::text[])", [s.siteId, s.tenantId, locales])
  await sql("INSERT INTO edge_route(hostname, tenant_id, site_id, release_id, site_status) VALUES ($1, $2, $3, NULL, 'SUBDOMAIN_ONLY')", [
    s.host,
    s.tenantId,
    s.siteId,
  ])
  await generateOnboardingDraft(db, owner(s) as never, { scheme: 'A', theme: 'technical', builtinThemeId: 'lighting-studio', locale: 'en' })
  return s
}

async function fetchPage(s: Seller, at: string) {
  const res = await worker.fetch(new Request(`https://${s.host}${at}`))
  return { status: res.status, html: await res.text() }
}

/** What a buyer can read or a script can put on screen: markup without the script and style sources. */
const readable = (html: string) => html.replace(/<(script|style)\b[\s\S]*?<\/\1>/g, '')

async function publishHome(s: Seller) {
  stepMs += 60_000
  currentSession.mockResolvedValue(owner(s))
  const home = await loadHomeDraft(db, owner(s), 'en')
  if (home.status !== 'ok' || !home.page) throw new Error('no home draft')
  const receipt = await publishReleaseAction(home.page, 'en')
  if (!receipt.ok) throw new Error(`publish failed: ${JSON.stringify(receipt)}`)
}

beforeAll(async () => {
  root = mkdtempSync(path.join(tmpdir(), 'b28-lang-content-'))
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
  worker = createStorefrontWorker({ runtime, nowMs: () => now().getTime() })
  A = await seller('b28-a')
  B = await seller('b28-b')
}, 180_000)

afterAll(async () => {
  configureStorefrontPublishTarget(null)
  vi.unstubAllEnvs()
  await fx?.close()
  rmSync(root, { recursive: true, force: true })
})

/** Fills every text the translation screen lists with Traditional Chinese, as the merchant did. */
async function translateEverything(s: Seller) {
  await setSecondLocale(db, owner(s), 'zh-TW')
  const state = await loadSiteTranslation(db, owner(s))
  for (const page of state?.pages ?? []) {
    const values = Object.fromEntries(page.strings.map((t, i) => [t.key, `繁體譯文${i}`]))
    expect(await savePageTranslation(db, owner(s), { pageKey: page.key, values })).toEqual({ ok: true })
  }
}

const languagesScreen = async (s: Seller) => {
  currentSession.mockResolvedValue(owner(s))
  return renderToStaticMarkup(createElement('div', null, await SiteLanguagesPage({})))
}

async function publishLanguages(s: Seller) {
  stepMs += 60_000
  currentSession.mockResolvedValue(owner(s))
  await expect(publishLanguagesAction()).rejects.toThrow('redirect:/site/languages?done=published')
}

type DesignerFields = Parameters<typeof saveInquiryDesigner>[3]['fields']
const designerFields = async (s: Seller) =>
  (await sql<{ fields: DesignerFields }>("SELECT settings -> 'inquiryFormDesigner' AS fields FROM site WHERE id = $1", [s.siteId]))[0]?.fields ?? []

describe('a zh-TW site speaks Traditional Chinese', () => {
  it('built-in labels, messages and menu are Traditional on every zh-TW page', async () => {
    await translateEverything(A)
    await publishLanguages(A)
    const paths = ['/zh-TW', '/zh-TW/contact', '/zh-TW/about', '/zh-TW/products', '/zh-TW/inquiry-basket', '/zh-TW/privacy', '/zh-TW/terms']
    const pages = await Promise.all(paths.map(async (p) => ({ p, ...(await fetchPage(A, p)) })))
    const served = pages.filter((page) => page.status === 200)
    expect(served.map((page) => page.p)).toContain('/zh-TW/contact')
    const found = served.flatMap((page) =>
      [...readable(page.html).matchAll(SIMPLIFIED)].map((m) => `${page.p}: ${readable(page.html).slice(m.index - 20, m.index + 10)}`),
    )
    expect(found).toEqual([])
    const contact = readable(served.find((page) => page.p === '/zh-TW/contact')?.html ?? '')
    for (const text of ['聯絡人姓名', '商務信箱', '公司介紹']) expect(contact).toContain(text)
    expect(await languagesScreen(A)).not.toContain('data-untranslated-form-label')
  }, 180_000)

  it('a label the merchant wrote in Simplified is listed for translation, not shown as Traditional', async () => {
    const fields = (await designerFields(B)).map((f) => (f.key === 'name' ? { ...f, labels: { ...f.labels, 'zh-CN': '您的称呼' } } : f))
    await saveInquiryDesigner(db, owner(B), B.siteId, { fields })
    await translateEverything(B)
    await publishLanguages(B)
    const contact = readable((await fetchPage(B, '/zh-TW/contact')).html)
    expect(contact).toContain('聯絡人姓名')
    expect(contact).not.toContain('您的称呼')
    const screen = await languagesScreen(B)
    expect(screen).toContain('data-untranslated-form-label')
    expect(screen).toContain('您的称呼')
    expect(screen).toContain('/editor/form-designer')
    expect(await languagesScreen(A)).not.toContain('您的称呼')

    const translated = (await designerFields(B)).map((f) => (f.key === 'name' ? { ...f, labels: { ...f.labels, 'zh-TW': '您的稱呼' } } : f))
    await saveInquiryDesigner(db, owner(B), B.siteId, { fields: translated })
    await publishLanguages(B)
    expect(readable((await fetchPage(B, '/zh-TW/contact')).html)).toContain('您的稱呼')
    expect(await languagesScreen(B)).not.toContain('data-untranslated-form-label')
  }, 180_000)
})

/** Every zh-TW page a buyer can reach by following links from the zh-TW home page. */
async function crawl(s: Seller, extra: string[]) {
  const seen = new Map<string, string>()
  const queue = ['/zh-TW', ...extra]
  for (let at = queue.shift(); at !== undefined; at = queue.shift()) {
    if (seen.has(at)) continue
    const page = await fetchPage(s, at)
    if (page.status !== 200) continue
    seen.set(at, page.html)
    for (const m of readable(page.html).matchAll(/href="(\/zh-TW[^"#?]*)/g)) queue.push(m[1]?.replace(/\/$/, '') ?? '')
  }
  return seen
}

describe('a zh-TW site generated before this change', () => {
  it('shows Traditional built-in texts on every page, in the chat, on the quote page and in the receipt mail', async () => {
    const C = await seller('b28-c', ['en', 'zh-TW'])
    // the menu as such a site saved it, plus one item the merchant worded themself
    const [site] = await sql<{ nav: { label: Record<string, string>; link: unknown }[] }>("SELECT settings #> '{header,nav}' AS nav FROM site WHERE id = $1", [
      C.siteId,
    ])
    const legacy = ['首页', '公司介绍', '联系我们']
    const nav = (site?.nav ?? []).map((item, i) => ({ ...item, label: { ...item.label, 'zh-TW': legacy[i] ?? '' } }))
    const own = { ...nav[1], label: { en: 'Our plant', 'zh-TW': '我们的工厂' } }
    await sql("UPDATE site SET settings = jsonb_set(settings, '{header,nav}', $2::jsonb) WHERE id = $1", [C.siteId, JSON.stringify([...nav, own])])
    const product = await createExtendedPgRepositories(db).upsertProductInDb({
      ...owner(C),
      sku: 'HB-100',
      modelNo: 'HB-100',
      nameZh: '工礦燈',
      slug: 'hb-100',
      status: 'ACTIVE',
    })
    const repos = createPgDatabaseRepositories(db)
    for (const [attributeKey, value] of [
      ['wattage', { t: 'number', n: 100, unit: 'W' }],
      ['moq', { t: 'number', n: 50, unit: 'pcs' }],
    ] as const) {
      const fact = await repos.createDraftFactInDb({
        ...owner(C),
        subjectType: 'PRODUCT',
        subjectId: product.id,
        attributeKey,
        origin: 'OWNER_INPUT',
        value,
      } as never)
      await repos.confirmFactInDb({ tenantId: C.tenantId, actor: { type: 'USER', id: C.userId }, factId: fact.id })
    }
    await setWebChatEnabled(db, owner(C) as never, true)
    // as that merchant did: fill only what the translation screen still lists
    for (const page of (await loadSiteTranslation(db, owner(C)))?.pages ?? []) {
      if (page.strings.every((t) => t.target !== '')) continue
      console.log(
        'missing',
        page.type,
        page.route,
        page.strings
          .filter((t) => t.target === '')
          .map((t) => `${t.key}=${t.source}`)
          .join(' | '),
      )
      const values = Object.fromEntries(page.strings.map((t) => [t.key, t.target || '繁體譯文']))
      expect(await savePageTranslation(db, owner(C), { pageKey: page.key, values })).toEqual({ ok: true })
    }
    await publishLanguages(C)

    const pages = await crawl(C, ['/zh-TW/contact', '/zh-TW/inquiry-basket?add=HB-100', `/zh-TW/quote/${'q'.repeat(32)}`, '/zh-TW/privacy', '/zh-TW/terms'])
    expect([...pages.keys()].filter((at) => at.includes('/products/')).length).toBeGreaterThan(0)
    // the merchant's own menu item is the one Simplified text that stays
    const found = [...pages].flatMap(([at, html]) => {
      const text = readable(html).replaceAll('我们的工厂', '')
      return [...text.matchAll(SIMPLIFIED)].map((m) => `${at}: ${text.slice(m.index - 30, m.index + 15)}`)
    })
    console.log('crawled', [...pages.keys()].join(' '))
    expect(found).toEqual([])
    expect(pages.get('/zh-TW')).toContain('我们的工厂')

    // the chat answers without a database; the inquiry needs one so that the receipt mail is queued
    const [release] = await sql<{ id: string }>('SELECT current_release_id::text AS id FROM site WHERE id = $1', [C.siteId])
    const target = { tenantId: C.tenantId, siteId: C.siteId, releaseId: String(release?.id), canonicalSiteUrl: `https://${C.host}/` }
    const live = createStorefrontWorker({
      runtime,
      nowMs: () => stepMs,
      pgEdge: { edgeDb: createEntryDb(fx.appDriver, 'edge'), resolveSiteTarget: ({ hostname }) => (hostname === C.host ? target : null) },
    })
    const chat = await worker.fetch(
      new Request(`https://${C.host}/_api/chat`, {
        method: 'POST',
        headers: { origin: `https://${C.host}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          sessionId: 'b28-visitor-session-0001',
          visitorMessage: '你好',
          pagePath: '/zh-TW/',
          locale: 'zh-TW',
          'cf-turnstile-response': 'test-token',
        }),
      }),
    )
    const said = await chat.text()
    console.log('chat', chat.status, said)
    expect(said).toContain('【AI 助手】')
    expect(said.match(SIMPLIFIED)).toBeNull()

    const receipt = await queueReceipt(C, live)
    console.log('receipt', receipt)
    expect(receipt).toContain('詢價')
    expect(receipt.match(SIMPLIFIED)).toBeNull()

    // the acknowledgement of a data request sent from the privacy page
    const before = (await sql('SELECT 1 FROM outbound_message WHERE tenant_id = $1', [C.tenantId])).length
    const asked = await live.fetch(
      new Request(`https://${C.host}/_api/dsar`, {
        method: 'POST',
        headers: { origin: `https://${C.host}`, 'content-type': 'application/json', 'accept-language': 'zh-TW,zh;q=0.9' },
        body: JSON.stringify({ requestType: 'ACCESS', requesterEmail: 'lin@buyer.example.test', idempotencyKey: `b28-${randomUUID()}` }),
      }),
    )
    expect(asked.status).toBeLessThan(300)
    await vi.waitFor(async () => expect((await sql('SELECT 1 FROM outbound_message WHERE tenant_id = $1', [C.tenantId])).length).toBe(before + 1))
    const [ack] = await sql<{ text: string }>(
      "SELECT subject || ' ' || body_text AS text FROM outbound_message WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT 1",
      [C.tenantId],
    )
    expect(ack?.text).toContain('個人資料請求')
    expect(ack?.text.match(SIMPLIFIED)).toBeNull()
  }, 180_000)
})

async function queueReceipt(s: Seller, live: typeof worker) {
  const res = await live.fetch(
    new Request(`https://${s.host}/_api/inquiry`, {
      method: 'POST',
      headers: { origin: `https://${s.host}`, 'content-type': 'application/json', 'accept-language': 'zh-TW' },
      body: JSON.stringify({
        idempotencyKey: `b28-${randomUUID()}`,
        name: 'Lin',
        email: 'lin@buyer.example.test',
        message: 'HB-100',
        landingPath: '/zh-TW/contact',
        consent: { explicit: true, source: 'storefront_json' },
        'cf-turnstile-response': 'test-token',
      }),
    }),
  )
  expect(res.status).toBe(202)
  await vi.waitFor(async () => expect((await sql('SELECT 1 FROM outbound_message WHERE tenant_id = $1', [s.tenantId])).length).toBeGreaterThan(0))
  const [mail] = await sql<{ subject: string; body: string }>('SELECT subject, body_text AS body FROM outbound_message WHERE tenant_id = $1', [s.tenantId])
  return `${mail?.subject}\n${mail?.body}`
}

async function post(session: { tenantId: string; userId: string }, fields: Record<string, string | string[]>) {
  currentSession.mockResolvedValue(session)
  const form = new FormData()
  for (const [k, v] of Object.entries(fields)) for (const item of [v].flat()) form.append(k, item)
  return marketing(new Request(`${ORIGIN}/api/r3/marketing`, { method: 'POST', headers: { origin: ORIGIN, accept: 'application/json' }, body: form }))
}

const hub = async (session: { tenantId: string; userId: string }) => {
  currentSession.mockResolvedValue(session)
  return renderToStaticMarkup(createElement('div', null, await ContentHubPage()))
}

describe('content hub state of an article whose page is gone', () => {
  it('says it is off the site, offers no dead link, publishes it again and takes it off', async () => {
    const repos = createPgDatabaseRepositories(db)
    const draft = await repos.createDraftFactInDb({
      ...owner(A),
      subjectType: 'COMPANY',
      subjectId: null,
      attributeKey: 'employee_count',
      origin: 'OWNER_INPUT',
      value: { t: 'number', n: 220 },
    } as never)
    const factId = (await repos.confirmFactInDb({ tenantId: A.tenantId, actor: { type: 'USER', id: A.userId }, factId: draft.id })).confirmed.id
    const title = 'Control Wiring Guide for Office Luminaires'
    stepMs += 60_000
    expect(
      (
        await post(owner(A), {
          action: 'create_article',
          contentKind: 'APPLICATION_GUIDE',
          locale: 'en',
          title,
          summary: 'Wiring routes for site teams.',
          factIds: [factId],
        })
      ).status,
    ).toBeLessThan(400)
    const [article] = await sql<{ id: string; slug: string }>('SELECT id::text AS id, slug FROM content_hub_article WHERE tenant_id = $1', [A.tenantId])
    const id = String(article?.id)
    const at = `/resources/${article?.slug}`
    const publishArticle = async () => {
      stepMs += 60_000
      expect((await post(owner(A), { action: 'one_click_publish_article', articleId: id, factIds: [factId] })).status).toBe(303)
      expect((await fetchPage(A, at)).status).toBe(200)
    }
    const stored = async () =>
      (await sql<{ status: string; site_page_id: string | null }>('SELECT status, site_page_id FROM content_hub_article WHERE id = $1', [id]))[0]
    const liveLink = new RegExp(`<a href="[^"]*${at}"`)

    await publishArticle()
    const published = await hub(owner(A))
    expect(published).toMatch(liveLink)
    expect(published).toContain(`/editor?pageId=${(await stored())?.site_page_id}&amp;locale=en`)
    expect(published).toContain('value="remove_article_page"')
    const viewerHub = await hub(viewer(A))
    expect(viewerHub).not.toContain('value="remove_article_page"')
    expect(await hub(owner(B))).not.toContain(title)
    expect((await post(viewer(A), { action: 'remove_article_page', articleId: id })).status).toBe(403)
    expect((await post(owner(B), { action: 'remove_article_page', articleId: id })).status).toBe(404)
    expect((await stored())?.site_page_id).not.toBeNull()

    // deleted in the editor, the site not yet published: the buyer can still read it
    await deleteSitePage(db, owner(A), { pageId: String((await stored())?.site_page_id) })
    const pending = await hub(owner(A))
    expect(await stored()).toEqual({ status: 'PUBLISHED', site_page_id: null })
    expect(pending).toContain('still online until you publish the site')
    expect(pending).toMatch(liveLink)

    await publishHome(A)
    expect((await fetchPage(A, at)).status).toBe(404)
    const gone = await hub(owner(A))
    expect(gone).toContain('NOT ON THE SITE')
    expect(gone).not.toContain('PUBLISHED · Confirmed')
    expect(gone).not.toMatch(liveLink)
    expect(gone).toContain('value="one_click_publish_article"')

    await publishArticle()
    expect(await hub(owner(A))).toContain('PUBLISHED · Confirmed')

    // taken off from the hub
    expect((await post(owner(A), { action: 'remove_article_page', articleId: id })).status).toBe(303)
    expect((await stored())?.site_page_id).toBeNull()
    await publishHome(A)
    expect((await fetchPage(A, at)).status).toBe(404)
    expect(await hub(owner(A))).toContain('NOT ON THE SITE')
  }, 180_000)
})
