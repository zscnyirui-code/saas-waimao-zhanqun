// What a shop publishes when its website chat is switched off. A chat with a real inbox keeps its row and is only hidden, so
// "off" has to be read from the switch: no page may carry the built-in chat window, its button or its script. Real switch,
// publish and preview actions, real migrations (PGlite with row level security), the real compiler.
import { randomUUID } from 'node:crypto'
import { createExtendedPgRepositories } from '@platform/db-repositories'
import type { PageData } from '@platform/sitespec'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const env = vi.hoisted(() => ({ session: { tenantId: '', userId: '' }, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: env.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => env.session, requireSession: async () => env.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))

import { previewAction, publishReleaseAction } from '@/app/editor/actions'
import { previewLinkAction } from '@/app/editor/preview-actions'
import { getDefaultStorefrontPublishBundle, resetDefaultStorefrontPublishBundle } from '@/server/merchant-site-compile'
import { generateOnboardingDraft } from '@/server/onboarding-generate'
import { loadHomeDraft } from '@/server/pages'
import { createPreviewLink, openPreview } from '@/server/site-preview-links'
import { setWebChatEnabled } from '@/server/web-chat-pg'

type Files = Readonly<Record<string, { readonly content: string | Uint8Array; readonly contentType: string }>>
type Inbox = 'with a token' | 'without a token'

/** The folder of each language of the site in what is published */
const LANGUAGES = ['', 'zh-CN/', 'zh-TW/']
/** The page on which the merchant placed the section that opens the chat */
const TALK = '/talk'

let tdb: TestDb
let db: ReturnType<typeof createEntryDb>
/** The files of every release that went online, by shop, the newest last */
const online = new Map<string, Files[]>()

beforeAll(async () => {
  vi.stubEnv('ADMIN_SESSION_SECRET', 'a-secret-for-the-links-of-this-test')
  tdb = await createTestDb()
  db = createEntryDb(tdb.appDriver, 'admin')
  env.getDb.mockResolvedValue(db)
  resetDefaultStorefrontPublishBundle()
  const engine = getDefaultStorefrontPublishBundle()?.siteEngine
  if (!engine) throw new Error('nowhere to publish to')
  const write = engine.publishStaticRelease.bind(engine)
  vi.spyOn(engine, 'publishStaticRelease').mockImplementation(async (input) => {
    const written = await write(input)
    online.set(input.tenantId, [...(online.get(input.tenantId) ?? []), input.files])
    return written
  })
}, 120_000)
afterAll(async () => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  resetDefaultStorefrontPublishBundle()
  await tdb?.close()
})

const platform = async <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) =>
  tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query<T>(sql, params)).rows
  })

interface Shop {
  session: { tenantId: string; userId: string }
  siteId: string
  pageId: string
  home: PageData
  /** the next preview is drawn anew: the previews of one version are kept for a while */
  previews: number
}

async function openShop(slug: string, talk = false): Promise<Shop> {
  const session = { tenantId: randomUUID(), userId: randomUUID() }
  await platform(
    `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
     VALUES ($1, $2, 'Chat Lighting', '晨光照明', 'MY', 'lighting', '1.0', 'ACTIVE')`,
    [session.tenantId, slug],
  )
  await platform("INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, 'Owner')", [session.userId, `owner@${slug}.test`])
  await platform("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [session.tenantId, session.userId])
  await platform('INSERT INTO company_profile (tenant_id) VALUES ($1)', [session.tenantId])
  await platform("INSERT INTO site (tenant_id, default_locale, locales) VALUES ($1, 'en', ARRAY['en', 'zh-CN', 'zh-TW'])", [session.tenantId])
  env.session = session
  await generateOnboardingDraft(db, session, { scheme: 'A', theme: 'technical', builtinThemeId: 'lighting-industrial', locale: 'en' })
  await createExtendedPgRepositories(db).upsertProductInDb({ ...session, sku: 'AL-100', modelNo: null, nameZh: 'Lamp', slug: 'lamp', status: 'ACTIVE' })
  if (talk) await placeLauncher(session)
  const loaded = await loadHomeDraft(db, session, 'en')
  if (loaded.status !== 'ok' || !loaded.page) throw new Error('no draft')
  return { session, siteId: loaded.siteId, pageId: loaded.pageId, home: loaded.page, previews: 0 }
}

/** A page of the shop's own with the section that opens the chat, in the three languages */
async function placeLauncher(session: Shop['session']): Promise<void> {
  const page = (title: string) => ({
    root: { props: { title } },
    content: [
      { type: 'ChatLauncher', props: { id: 'talk-chat', _v: 1, title, buttonLabel: title, position: 'floating' } },
      {
        type: 'InquiryForm',
        props: { id: 'talk-form', _v: 1, title, extraFields: [], submitLabel: title, consentText: title, successMessage: title },
      },
    ],
  })
  const data = JSON.stringify({ schemaVersion: 1, locales: { en: page('Talk to us'), 'zh-CN': page('在线咨询'), 'zh-TW': page('線上諮詢') } })
  const [row] = await platform<{ id: string }>(
    `INSERT INTO page (tenant_id, site_id, route, page_type, draft_data, draft_version)
     SELECT tenant_id, id, $2, 'CUSTOM', $3::jsonb, 1 FROM site WHERE tenant_id = $1 RETURNING id`,
    [session.tenantId, TALK, data],
  )
  await platform("INSERT INTO page_version (tenant_id, page_id, version, data, author_type) VALUES ($1, $2, 1, $3::jsonb, 'SYSTEM')", [
    session.tenantId,
    row?.id,
    data,
  ])
}

/** The platform connects the shop to a real inbox */
async function connectInbox(shop: Shop, inbox: Inbox): Promise<void> {
  const id = randomUUID()
  await platform("INSERT INTO channel_account (id, tenant_id, channel, label) VALUES ($1, $2, 'WEB_CHAT', 'Website chat')", [id, shop.session.tenantId])
  await platform("UPDATE channel_account SET hub_inbox_id = $2, chatwoot_website_token = $3, status = 'ACTIVE' WHERE id = $1", [
    id,
    `inbox-${id}`,
    inbox === 'with a token' ? id.replaceAll('-', '').slice(0, 24) : null,
  ])
}
const turn = (shop: Shop, on: boolean) => setWebChatEnabled(db, shop.session, on)

async function publish(shop: Shop): Promise<Files> {
  env.session = shop.session
  const before = online.get(shop.session.tenantId)?.length ?? 0
  const [page] = await platform<{ version: number }>('SELECT draft_version AS version FROM page WHERE id = $1', [shop.pageId])
  const result = await publishReleaseAction(shop.home, 'en', { siteId: shop.siteId, pageId: shop.pageId, expectedDraftVersion: page?.version })
  expect(result).toMatchObject({ ok: true })
  const releases = online.get(shop.session.tenantId) ?? []
  expect(releases).toHaveLength(before + 1)
  return releases.at(-1) as Files
}

/**
 * Anything of the built-in chat in a page: the window, its button, a section that opens it, its style sheet or its script.
 * (The privacy page names the browser's "buyer-chat-key", and the style sheet of every site has rules for the section.)
 */
const CHAT = /data-buyer-chat-widget|buyer-chat-(?:root|fab|dialog|widget)|data-chat-open|class="block-chat-launcher|\/_api\/chat/
const WINDOW = /<div class="buyer-chat-root"[\s\S]*<dialog id="buyer-chat-dialog"/
const SCRIPT = /<script src="\/(assets\/buyer-chat-widget\.[0-9a-f]+\.js)" defer>/
const STYLE = /<link rel="stylesheet" href="\/(assets\/buyer-chat-widget\.[0-9a-f]+\.css)">/

const pagesOf = (files: Files) =>
  Object.entries(files)
    .filter(([, file]) => file.contentType.startsWith('text/html'))
    .map(([name, file]) => ({ name, html: String(file.content) }))
const chatFiles = (files: Files) => Object.keys(files).filter((name) => /buyer-chat/.test(name))
const withChat = (files: Files) =>
  pagesOf(files)
    .filter(({ html }) => CHAT.test(html))
    .map(({ name }) => name)
    .sort()

/** The pages that carry the chat: those of the site itself, not the forms and notices the platform adds (basket, quote, status) */
const SITE_PAGES = ['index', '404', 'company/index', 'contact/index', 'privacy/index', 'terms/index', 'products/index', 'products/lamp/index']
function expectChatEverywhere(files: Files, own: string[] = []): void {
  expect(withChat(files)).toEqual(LANGUAGES.flatMap((folder) => [...SITE_PAGES, ...own].map((name) => `${folder}${name}.html`)).sort())
  for (const { name, html } of pagesOf(files).filter((page) => CHAT.test(page.html))) {
    expect(WINDOW.test(html), name).toBe(true)
    for (const part of [SCRIPT, STYLE]) expect(Object.keys(files), name).toContain(part.exec(html)?.[1])
  }
}
function expectNoChat(files: Files): void {
  expect(pagesOf(files).map((page) => page.name)).toEqual(
    expect.arrayContaining(LANGUAGES.flatMap((folder) => SITE_PAGES.map((name) => `${folder}${name}.html`))),
  )
  expect.soft(withChat(files)).toEqual([])
  expect.soft(chatFiles(files)).toEqual([])
}

/** The three ways to look at the draft before it goes online: the editor's preview, a link in it, and the link to share */
async function previews(shop: Shop): Promise<Record<string, string>> {
  env.session = shop.session
  const [page] = await platform<{ version: number }>('SELECT draft_version AS version FROM page WHERE id = $1', [shop.pageId])
  const version = page?.version as number
  const seen: Record<string, string> = {}
  const overrides = { color: { primary: `#1234${String(10 + ++shop.previews)}` } }
  for (const locale of ['en', 'zh-CN'] as const) {
    const home = await previewAction(shop.home, locale, {}, shop.pageId, version)
    if (!home.ok) throw new Error(home.message)
    seen[`editor ${locale}`] = home.html
  }
  const linked = await previewLinkAction({ pageId: shop.pageId, version, locale: 'en', overrides, address: '/contact' })
  if (!linked.ok) throw new Error(linked.reason)
  seen['link in the preview'] = linked.html
  const { url } = (await createPreviewLink(db, shop.session, shop.siteId, { scope: 'draft', hours: 24, note: null }, 'https://admin.neutral-host.test')) as {
    url: string
  }
  const shared = await openPreview(db, new URL(url).pathname.split('/')[3] ?? '')
  for (const folder of LANGUAGES) seen[`shared ${folder || 'en'}`] = String((await shared?.file(`${folder}index.html`))?.content ?? '')
  for (const [name, html] of Object.entries(seen)) expect(html, name).toContain('<html lang="')
  return seen
}
const chatIn = (seen: Record<string, string>) => Object.keys(seen).filter((name) => CHAT.test(seen[name] as string))

const SHOPS: [string, string, (shop: Shop) => Promise<void>][] = [
  ['an inbox with a token', 'inbox-token', (shop) => connectInbox(shop, 'with a token')],
  ['an inbox without a token', 'inbox-only', (shop) => connectInbox(shop, 'without a token')],
  ['the built-in chat', 'built-in', (shop) => turn(shop, true)],
  [
    'the built-in chat and an inbox',
    'both',
    async (shop) => {
      await turn(shop, true)
      await connectInbox(shop, 'with a token')
    },
  ],
]

describe.each(SHOPS)('a shop with %s', (_name, slug, connect) => {
  it('publishes the chat window while chat is on, none of it once it is off, and the window again when it is back on', async () => {
    const shop = await openShop(slug)
    await connect(shop)
    const first = await publish(shop)
    expectChatEverywhere(first)
    const seen = await previews(shop)
    expect(chatIn(seen)).toEqual(Object.keys(seen))

    await turn(shop, false)
    const off = await publish(shop)
    expectNoChat(off)
    expect.soft(chatIn(await previews(shop))).toEqual([])
    // the same pages otherwise
    expect(pagesOf(off).map((p) => p.name)).toEqual(pagesOf(first).map((p) => p.name))

    await turn(shop, true)
    const again = await publish(shop)
    expectChatEverywhere(again)
    expect(chatFiles(again)).toEqual(chatFiles(first))
    expect(chatIn(await previews(shop))).toEqual(Object.keys(seen))
  }, 120_000)
})

it('a shop that never had a chat publishes none', async () => {
  const shop = await openShop('never')
  expectNoChat(await publish(shop))
  expect(chatIn(await previews(shop))).toEqual([])
}, 60_000)

it('the switch of one shop has no effect on what another publishes', async () => {
  const on = await openShop('neighbour-on')
  const off = await openShop('neighbour-off')
  const none = await openShop('neighbour-none')
  await connectInbox(on, 'with a token')
  await connectInbox(off, 'with a token')
  await turn(off, false)
  expectChatEverywhere(await publish(on))
  expectNoChat(await publish(off))
  expectNoChat(await publish(none))
}, 120_000)

describe('a page on which the merchant placed the section that opens the chat', () => {
  const TALK_PAGES = LANGUAGES.map((folder) => `${folder}talk/index.html`).sort()

  // The section opens a window, so it brings the window along on its own page whatever the switch says; the pages without
  // it have none. This is what a shop with the built-in chat publishes, and a shop with an inbox publishes the same.
  it.each(SHOPS)(
    'with chat off, in a shop with %s: the window is on that page alone',
    async (_name, slug, connect) => {
      const shop = await openShop(`talk-${slug}`, true)
      await connect(shop)
      expectChatEverywhere(await publish(shop), ['talk/index'])

      await turn(shop, false)
      const files = await publish(shop)
      expect(withChat(files)).toEqual(TALK_PAGES)
      for (const { name, html } of pagesOf(files).filter((p) => TALK_PAGES.includes(p.name))) {
        expect(html, name).toContain('class="block-chat-launcher')
        expect(WINDOW.test(html), name).toBe(true)
        for (const part of [SCRIPT, STYLE]) expect(Object.keys(files), name).toContain(part.exec(html)?.[1])
      }
    },
    90_000,
  )
})
