// D5-01: independent acceptance tests for switching on the website chat window from the back office (/live-chat).
// Today the published merchant site never carries the chat window and the merchant has no way to ask for it.
// Expected: off until the merchant switches it on; after the next publish every page of that merchant's site carries the chat window,
// which says it is an AI before the first message; roles without page editing are refused; other merchants are not affected.
//
// Interface these tests define (the control itself: d5-chat-window-switch-ui.test.ts):
//   GET/PUT /api/merchant/site/chat   body and answer { enabled: boolean }; stored with the site's other settings
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const browser = vi.hoisted(() => ({ getDb: vi.fn(), session: { tenantId: '', userId: '' } }))
vi.mock('@/server/db', () => ({ getDb: browser.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => browser.session, requireSession: async () => browser.session }))

import { PUT as saveInquiryForm } from '@/app/api/merchant/site/inquiry-settings/route'
import { demoHomePage } from '@/app/editor/demo-page'
import { assembleMerchantSiteSpecFromDb, compileAndCutoverStorefrontRelease } from '@/server/merchant-site-compile'

const ORIGIN = 'https://admin.neutral-host.test'
const URL_CHAT = `${ORIGIN}/api/merchant/site/chat`
const src = (path: string) => new URL(`../src/${path}`, import.meta.url).pathname

interface ChatRoute {
  GET(request: Request): Promise<Response>
  PUT(request: Request): Promise<Response>
}
const chatRoute = async () => (await import(/* @vite-ignore */ src('app/api/merchant/site/chat/route.ts'))) as ChatRoute
const write = (url: string, body: unknown, origin = ORIGIN) =>
  new Request(url, { method: 'PUT', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify(body) })
const save = async (body: unknown, origin?: string) => (await chatRoute()).PUT(write(URL_CHAT, body, origin))
const load = async () => (await chatRoute()).GET(new Request(URL_CHAT))

type Who = { tenantId: string; userId: string; siteId: string }

describe('website chat window: the merchant switches it on and the published site carries it', () => {
  let tdb: TestDb
  const who = {} as Record<'owner' | 'sales' | 'other', Who>

  async function publishedPages(as: Who): Promise<[string, string][]> {
    const db = await browser.getDb()
    const session = { tenantId: as.tenantId, userId: as.userId } as never
    const assembled = await assembleMerchantSiteSpecFromDb({ db, session, siteId: as.siteId, activeLocale: 'en', activeHomePage: demoHomePage('en') })
    let published: Record<string, { content: string | Uint8Array }> = {}
    await compileAndCutoverStorefrontRelease({
      target: {
        siteEngine: {
          validatePlatformSubdomain: (label) => ({ allowed: true, normalizedLabel: label }),
          allocatePlatformSubdomain: (_tenant, label) => `${label}.sites.neutral-host.test`,
          publishStaticRelease: async (input) => {
            published = input.files
            return { storagePrefix: 'releases/r1/' }
          },
        },
      },
      repos: {} as never,
      session,
      releaseId: randomUUID(),
      assembled,
      confirmedFacts: new Map(),
    })
    return Object.entries(published).map(([path, file]) => [path, String(file.content)])
  }
  const homeOf = (files: [string, string][]) => {
    const html = files.find(([path]) => path === 'index.html')?.[1] ?? ''
    expect(html).toContain('</html>')
    return html
  }
  const hasChat = (files: [string, string][]) => homeOf(files).includes('data-buyer-chat-widget="true"')

  beforeAll(async () => {
    tdb = await createTestDb()
    browser.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      for (const [name, role] of [
        ['owner', 'OWNER'],
        ['other', 'OWNER'],
        ['sales', 'SALES'],
      ] as const) {
        const userId = randomUUID()
        const tenantId = name === 'sales' ? who.owner.tenantId : randomUUID()
        const siteId = name === 'sales' ? who.owner.siteId : randomUUID()
        await tx.query('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $2)', [userId, `${name}@chat-switch.test`])
        if (name !== 'sales') {
          await tx.query(
            `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
             VALUES ($1, $2, $2, $2, 'CN', 'lighting', '1.0', 'ACTIVE')`,
            [tenantId, `chat-switch-${name}`],
          )
          await tx.query(`INSERT INTO site (id, tenant_id, default_locale, locales) VALUES ($1, $2, 'en', ARRAY['en'])`, [siteId, tenantId])
        }
        await tx.query(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')`, [tenantId, userId, role])
        who[name] = { tenantId, userId, siteId }
      }
    })
  }, 120_000)
  beforeEach(() => {
    browser.session = who.owner
  })
  afterAll(async () => {
    await tdb?.close()
  })

  it('is off at first; once switched on, the published site opens a chat window that says it is an AI, for this merchant only', async () => {
    expect(hasChat(await publishedPages(who.owner))).toBe(false)
    const before = await load()
    expect(before.status).toBe(200)
    expect(await before.json()).toMatchObject({ enabled: false })

    // A repeated click stores the same thing.
    for (let i = 0; i < 2; i++) {
      const res = await save({ enabled: true })
      expect(res.status).toBe(200)
      expect(await res.json()).toMatchObject({ enabled: true })
    }
    expect(await (await load()).json()).toMatchObject({ enabled: true })

    const files = await publishedPages(who.owner)
    expect(hasChat(files)).toBe(true)
    expect(homeOf(files)).toContain('AI Disclosure: You are chatting with an AI assistant.')
    const script = /src="\/(assets\/buyer-chat-widget\.[0-9a-f]+\.js)"/.exec(homeOf(files))?.[1]
    expect(files.map(([path]) => path)).toContain(script)

    expect(hasChat(await publishedPages(who.other))).toBe(false)
    browser.session = who.other
    expect(await (await load()).json()).toMatchObject({ enabled: false })
  })

  it('saving the inquiry form keeps the chat window on, and switching off removes it at the next publish', async () => {
    const form = {
      inquiryForm: {
        fields: [{ key: 'email', labelEn: 'Work email', labelZh: '工作邮箱', required: true }],
        postSubmitMessageEn: 'Thank you.',
        postSubmitMessageZh: '谢谢。',
      },
    }
    const saveForm = async () => (await saveInquiryForm(write(`${ORIGIN}/api/merchant/site/inquiry-settings`, form))).status
    expect(await saveForm()).toBe(200)
    expect((await save({ enabled: true })).status).toBe(200)
    expect(await saveForm()).toBe(200)
    expect(hasChat(await publishedPages(who.owner))).toBe(true)

    expect((await save({ enabled: false })).status).toBe(200)
    expect(hasChat(await publishedPages(who.owner))).toBe(false)
  })

  it('refuses a SALES member, a foreign origin and a malformed body, and changes nothing', async () => {
    expect((await save({ enabled: false })).status).toBe(200)
    browser.session = who.sales
    const refused = await save({ enabled: true })
    expect(refused.status).toBe(403)
    expect(await refused.json()).toMatchObject({ error: 'forbidden' })
    browser.session = who.owner
    expect((await save({ enabled: true }, 'https://evil.example')).status).toBe(403)
    for (const body of [{ enabled: 'yes' }, {}, { enabled: true, tenantId: who.other.tenantId }]) {
      const res = await save(body)
      expect(res.status).toBe(400)
      expect(await res.json()).toMatchObject({ error: 'invalid_input' })
    }
    expect(await (await load()).json()).toMatchObject({ enabled: false })
  })
})
