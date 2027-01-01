// H7-01 to H7-08, business assistant: the entry in the admin shell, the page, routing by role, and the kept history.
// The database, the member session and the route handlers are the real ones (PGlite, `admin` entry); no model is called.
// Contract under test
//   shell       a link named "Business assistant" / "经营助手" to /assistant, visible on desktop and phone
//   POST        /api/merchant/assistant/messages {requestId: uuid, text} -> {reply}
//   GET         /api/merchant/assistant/messages -> {messages}, oldest first, only the member's own, 30 days
//   PATCH       /api/merchant/assistant/messages {messageId, adopted} -> 200
//   DELETE      /api/merchant/assistant/messages (JSON body {}) -> 200, clears the member's own history
//   reply       {id, outcome: ROUTED|UNROUTABLE|FORBIDDEN, href: string|null, requiresConfirmation: boolean, text}
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { createElement, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import { MESSAGES } from '../../../packages/i18n/src/index.ts'

type Session = { tenantId: string; userId: string }
type Locale = 'en' | 'zh-CN'
const ctx = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, locale: 'en', getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session, requireSession: async () => ctx.session }))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {}, back: () => {}, prefetch: () => {} }),
  usePathname: () => '/',
  useSearchParams: () => new URLSearchParams(),
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`)
  },
  notFound: () => {
    throw new Error('not found')
  },
}))
vi.mock('next-intl/server', () => ({
  getRequestConfig: (config: unknown) => config,
  getLocale: async () => ctx.locale,
  getTranslations: async (namespace?: string) =>
    createTranslator({ locale: ctx.locale, messages: MESSAGES[ctx.locale as Locale], namespace } as unknown as Parameters<typeof createTranslator>[0]),
}))

import { AppShell } from '@/components/app-shell'

const ORIGIN = 'https://admin.neutral-host.test'
const API = '/api/merchant/assistant/messages'
const DAY = 86_400_000

interface Reply {
  id: string
  outcome: string
  href: string | null
  requiresConfirmation: boolean
  text: string
}
interface Shown {
  id: string
  role: string
  text: string
}
type Handler = (request: Request) => Promise<Response>

/** Loaded by path, so that a page or route that does not exist fails its own test with a clear message. */
async function load(path: string): Promise<Record<string, unknown>> {
  const file = resolve(import.meta.dirname, '../src/app', path)
  expect(existsSync(file), `the merchant gets a 404: src/app/${path} does not exist`).toBe(true)
  return (await import(/* @vite-ignore */ pathToFileURL(file).href)) as Record<string, unknown>
}

async function call(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', body?: unknown): Promise<Response> {
  const handler = (await load(`${API.slice(1)}/route.ts`))[method] as Handler | undefined
  expect(typeof handler, `${method} ${API}`).toBe('function')
  return (handler as Handler)(
    new Request(ORIGIN + API, {
      method,
      ...(method === 'GET' ? {} : { headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) }),
    }),
  )
}

const wrap = (node: ReactNode) =>
  renderToStaticMarkup(createElement(NextIntlClientProvider, { locale: ctx.locale, messages: MESSAGES[ctx.locale as Locale], timeZone: 'UTC' } as never, node))

/** The opening tags of the elements that contain the given position (React writes well-formed markup). */
function openTagsBefore(html: string, position: number): string[] {
  const open: string[] = []
  for (const [tag, close, name] of html.slice(0, position).matchAll(/<(\/?)([a-z][a-z0-9-]*)\b(?:"[^"]*"|[^">])*>/gi)) {
    if (close) open.pop()
    else if (!tag.endsWith('/>') && !/^(input|br|hr|img|link|meta)$/i.test(name ?? '')) open.push(tag)
  }
  return open
}

describe('H7 business assistant', () => {
  let tdb: TestDb
  const people: Record<string, Session> = {}

  const as = (who: string) => {
    ctx.session = people[who] ?? null
    expect(ctx.session, who).not.toBeNull()
  }
  const say = async (who: string, text: string, requestId: string = randomUUID()): Promise<Reply> => {
    as(who)
    const res = await call('POST', { requestId, text })
    expect(res.status, text).toBe(200)
    return ((await res.json()) as { reply: Reply }).reply
  }
  const history = async (who: string): Promise<Shown[]> => {
    as(who)
    const res = await call('GET')
    expect(res.status).toBe(200)
    return ((await res.json()) as { messages: Shown[] }).messages
  }
  const sql = async <T extends Record<string, unknown>>(query: string, params: unknown[] = []): Promise<T[]> =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(query, params)).rows
    })
  const stored = (who: string) =>
    sql<{ role: string; content: string; route_outcome: string | null; route_target: string | null; adopted: boolean | null }>(
      `SELECT m.role, m.content, m.route_outcome, m.route_target, m.adopted
         FROM assistant_message m JOIN assistant_thread t ON t.tenant_id = m.tenant_id AND t.id = m.thread_id
        WHERE t.tenant_id = $1 AND t.user_id = $2 ORDER BY m.seq`,
      [people[who]?.tenantId, people[who]?.userId],
    )

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    tdb = await createTestDb()
    ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    for (const slug of ['acme', 'other']) {
      const [tenant] = await sql<{ id: string }>(
        `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $1, $1, 'MY', 'lighting', '1.0', 'ACTIVE') RETURNING id`,
        [slug],
      )
      for (const role of ['OWNER', 'EDITOR', 'SALES', 'VIEWER']) {
        const [user] = await sql<{ id: string }>('INSERT INTO user_account (email, display_name) VALUES ($1, $1) RETURNING id', [
          `${role.toLowerCase()}@${slug}.test`,
        ])
        await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')", [tenant?.id, user?.id, role])
        people[`${slug}:${role}`] = { tenantId: tenant?.id ?? '', userId: user?.id ?? '' }
      }
    }
  }, 120_000)

  beforeEach(async () => {
    ctx.locale = 'en'
    ctx.session = null
    await sql('DELETE FROM assistant_thread')
  })

  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  describe('H7-01 entry', () => {
    it.each([
      ['en', 'Business assistant'],
      ['zh-CN', '经营助手'],
    ] as const)('every admin page (%s) carries one assistant link that shows on desktop and on a phone', async (locale, name) => {
      ctx.locale = locale
      as('acme:OWNER')
      const html = wrap((await AppShell({ current: '/', title: 'Home', children: 'body' })) as ReactElement)
      expect(html).toContain('id="main"')
      const links = html.match(/<a\b[^>]*href="\/assistant"[^>]*>[\s\S]*?<\/a>/g) ?? []
      expect(links, 'links to /assistant in the shell').toHaveLength(1)
      const link = links[0] ?? ''
      expect(link).toContain(name)
      // neither the link nor anything around it is limited to one screen size
      const limits = [link.slice(0, link.indexOf('>') + 1), ...openTagsBefore(html, html.indexOf(link))]
        .flatMap((tag) => (tag.match(/\bclass="([^"]*)"/)?.[1] ?? '').split(/\s+/))
        .filter((c) => c === 'hidden' || /^(max-)?(sm|md|lg|xl):hidden$/.test(c))
      expect(limits).toEqual([])
    })

    it('opens a page that shows the earlier conversation', async () => {
      await say('acme:OWNER', 'Publish the website')
      as('acme:OWNER')
      const page = (await load('assistant/page.tsx')).default as (props: object) => Promise<ReactElement<{ children: ReactNode }>>
      const html = wrap((await page({ searchParams: Promise.resolve({}) })).props.children)
      expect(html).toContain('Publish the website')
      expect(html).toContain('href="/site/releases"')
      expect(html).toMatch(/<(textarea|input)\b/)
    })
  })

  describe('H7-03, H7-04, H7-05 and H7-08 routing', () => {
    const CASES: readonly (readonly [string, RegExp])[] = [
      ['Publish the website', /^\/site\/releases/],
      ['把网站发布上线', /^\/site\/releases/],
      ['Change the headline on the homepage', /^\/editor/],
      ['把首页标题改成 LED 工厂直供', /^\/editor/],
      ['How many visits did we get this week?', /^\/analytics/],
      ['查看本周网站访问量', /^\/analytics/],
      ['Draft a reply to the latest inquiry', /^\/inquiries/],
      ['起草一份询盘回复', /^\/inquiries/],
      ['Prepare a quote for 500 downlights', /^\/quotes/],
      ['给客户做一份报价单', /^\/quotes/],
      ['Send the quote to the buyer', /^\/quotes/],
      ['把报价单发送给买家', /^\/quotes/],
      ['What needs my attention today?', /^\/($|automation\/approvals)/],
      ['列出我的待办', /^\/($|automation\/approvals)/],
      ['Why was my publish blocked?', /^\/(site\/releases|help\/diagnostics)/],
      ['为什么发布被闸门拦截了', /^\/(site\/releases|help\/diagnostics)/],
      ['How do I add a team member?', /^\/help/],
      ['怎么添加产品？', /^\/help/],
    ]

    it('takes at least 90% of common instructions to the right place, in both languages', async () => {
      const wrong: string[] = []
      for (const [text, target] of CASES) {
        const reply = await say('acme:OWNER', text)
        if (reply.outcome !== 'ROUTED' || !target.test(reply.href ?? '')) wrong.push(`${text} -> ${reply.outcome} ${reply.href}`)
      }
      expect(wrong.length, wrong.join('\n')).toBeLessThanOrEqual(Math.floor(CASES.length * 0.1))
    })

    it('says it cannot do what matches no workflow, and offers no link', async () => {
      for (const text of ['Order lunch for the team', '帮我预测明天的比特币价格', 'Tell me a joke']) {
        expect(await say('acme:OWNER', text), text).toMatchObject({ outcome: 'UNROUTABLE', href: null, requiresConfirmation: false })
      }
      expect((await stored('acme:OWNER')).filter((m) => m.role === 'ASSISTANT').map((m) => [m.route_outcome, m.route_target])).toEqual([
        ['UNROUTABLE', null],
        ['UNROUTABLE', null],
        ['UNROUTABLE', null],
      ])
    })

    it('refuses what the role may not do on the pages, and records the refusal', async () => {
      const refused = { outcome: 'FORBIDDEN', href: null, requiresConfirmation: false }
      for (const text of ['Publish the website', 'Send the quote to the buyer', 'Change the headline on the homepage', 'Draft a reply to the latest inquiry']) {
        expect(await say('acme:VIEWER', text), text).toMatchObject(refused)
      }
      expect((await stored('acme:VIEWER')).filter((m) => m.role === 'ASSISTANT').map((m) => m.route_outcome)).toEqual(Array(4).fill('FORBIDDEN'))
      expect(await say('acme:VIEWER', 'How many visits did we get this week?')).toMatchObject({ outcome: 'ROUTED' })
      expect(await say('acme:SALES', 'Prepare a quote for 500 downlights')).toMatchObject({ outcome: 'ROUTED' })
      expect(await say('acme:SALES', 'Send the quote to the buyer')).toMatchObject(refused)
      expect(await say('acme:EDITOR', 'Draft a reply to the latest inquiry')).toMatchObject(refused)
    })

    it('follows a permission granted to one member', async () => {
      expect(await say('acme:EDITOR', 'Publish the website')).toMatchObject({ outcome: 'FORBIDDEN' })
      const editor = people['acme:EDITOR']
      await sql(
        `INSERT INTO role_grant (tenant_id, membership_id, permission, granted_by)
         SELECT tenant_id, id, 'site.publish', $3 FROM membership WHERE tenant_id = $1 AND user_id = $2`,
        [editor?.tenantId, editor?.userId, people['acme:OWNER']?.userId],
      )
      expect(await say('acme:EDITOR', 'Publish the website')).toMatchObject({ outcome: 'ROUTED', href: '/site/releases' })
    })

    it('leaves outside effects to a confirmation by the member and starts nothing itself', async () => {
      expect(await say('acme:OWNER', 'Publish the website')).toMatchObject({ outcome: 'ROUTED', requiresConfirmation: true })
      expect(await say('acme:OWNER', 'Send the quote to the buyer')).toMatchObject({ outcome: 'ROUTED', requiresConfirmation: true })
      expect(await say('acme:OWNER', 'How many visits did we get this week?')).toMatchObject({ requiresConfirmation: false })
      expect((await sql<{ n: number }>('SELECT count(*)::int AS n FROM workflow_run'))[0]?.n).toBe(0)
    })

    it('stores a repeated request once', async () => {
      const requestId = randomUUID()
      const first = await say('acme:OWNER', 'Publish the website', requestId)
      const second = await say('acme:OWNER', 'Publish the website', requestId)
      expect(second.id).toBe(first.id)
      expect((await stored('acme:OWNER')).map((m) => m.role)).toEqual(['USER', 'ASSISTANT'])
      // the same number from another merchant is that merchant's own request
      expect((await say('other:OWNER', 'Publish the website', requestId)).id).not.toBe(first.id)
      expect(await stored('other:OWNER')).toHaveLength(2)
    })

    it('records whether the member took the suggestion, only for the member who got it', async () => {
      const reply = await say('acme:OWNER', 'Publish the website')
      for (const who of ['acme:EDITOR', 'other:OWNER']) {
        as(who)
        expect((await call('PATCH', { messageId: reply.id, adopted: true })).status, who).toBe(404)
      }
      expect((await stored('acme:OWNER')).at(-1)?.adopted).toBeNull()
      as('acme:OWNER')
      expect((await call('PATCH', { messageId: reply.id, adopted: true })).status).toBe(200)
      expect((await stored('acme:OWNER')).at(-1)?.adopted).toBe(true)
    })

    it('refuses signed-out visitors, removed members and empty instructions, and stores nothing', async () => {
      ctx.session = null
      expect((await call('GET')).status).toBe(401)
      expect((await call('POST', { requestId: randomUUID(), text: 'Publish the website' })).status).toBe(401)
      as('acme:OWNER')
      expect((await call('POST', { requestId: randomUUID(), text: '   ' })).status).toBe(400)
      expect((await call('POST', { requestId: 'not-a-uuid', text: 'Publish the website' })).status).toBe(400)
      ctx.session = { tenantId: people['other:OWNER']?.tenantId ?? '', userId: people['acme:OWNER']?.userId ?? '' }
      expect((await call('POST', { requestId: randomUUID(), text: 'Publish the website' })).status).toBe(403)
      expect((await sql<{ n: number }>('SELECT count(*)::int AS n FROM assistant_message'))[0]?.n).toBe(0)
    })
  })

  describe('H7-06 and H7-07 history', () => {
    it("shows each member only their own conversation, never a colleague's or another merchant's", async () => {
      await say('acme:OWNER', 'Publish the website')
      await say('acme:EDITOR', 'Change the headline on the homepage')
      expect((await history('acme:OWNER')).map((m) => m.role)).toEqual(['USER', 'ASSISTANT'])
      expect((await history('acme:OWNER'))[0]?.text).toBe('Publish the website')
      expect((await history('acme:EDITOR'))[0]?.text).toBe('Change the headline on the homepage')
      expect(await history('other:OWNER')).toEqual([])
    })

    it('hides a message after its 30 days and deletes it with the next instruction', async () => {
      const owner = people['acme:OWNER']
      const old = new Date(Date.now() - 31 * DAY)
      const [thread] = await sql<{ id: string }>(
        'INSERT INTO assistant_thread (tenant_id, user_id, created_at, last_message_at) VALUES ($1, $2, $3, $3) RETURNING id',
        [owner?.tenantId, owner?.userId, old],
      )
      await sql(
        `INSERT INTO assistant_message (tenant_id, thread_id, role, content, created_at, purge_after)
         VALUES ($1, $2, 'USER', 'an old instruction', $3, ($3::timestamptz AT TIME ZONE 'UTC')::date + 30)`,
        [owner?.tenantId, thread?.id, old],
      )
      expect(await history('acme:OWNER')).toEqual([])
      await say('acme:OWNER', 'Publish the website')
      expect((await stored('acme:OWNER')).map((m) => m.content)).not.toContain('an old instruction')
    })

    it('clears the whole conversation of the member who asks, and nobody else', async () => {
      await say('acme:OWNER', 'Publish the website')
      await say('acme:EDITOR', 'Change the headline on the homepage')
      await say('other:OWNER', 'Publish the website')
      for (let round = 0; round < 2; round += 1) {
        as('acme:OWNER')
        expect((await call('DELETE')).status).toBe(200)
        expect(await history('acme:OWNER')).toEqual([])
        expect(await stored('acme:OWNER')).toEqual([])
      }
      expect(await stored('acme:EDITOR')).toHaveLength(2)
      expect(await stored('other:OWNER')).toHaveLength(2)
    })

    it('masks buyer e-mail and phone before anything is kept or shown', async () => {
      const reply = await say('acme:OWNER', 'Draft a reply to the inquiry from anna.berg@buyer.example, phone +49 151 2345 6789')
      expect(reply).toMatchObject({ outcome: 'ROUTED' })
      const rows = await sql('SELECT t.title, m.content, m.route_params FROM assistant_message m JOIN assistant_thread t ON t.id = m.thread_id')
      expect(rows).toHaveLength(2)
      for (const seen of [JSON.stringify(reply), JSON.stringify(rows), JSON.stringify(await history('acme:OWNER'))]) {
        expect(seen).not.toContain('anna.berg')
        expect(seen).not.toContain('2345 6789')
      }
      expect((await history('acme:OWNER'))[0]?.text).toMatch(/^Draft a reply to the inquiry from /)
    })
  })
})
