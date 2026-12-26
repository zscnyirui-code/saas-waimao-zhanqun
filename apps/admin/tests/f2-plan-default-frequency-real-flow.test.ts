// @vitest-environment happy-dom
// F2-02 /marketing/plans: default posts per week are Facebook 3, Instagram 3, LinkedIn 2, Pinterest 5, short video 1–2, X 3, and the
// merchant can change them. The page says a blank field keeps the default, so it has to say what that default is.
// The rendered page talks to the real route handlers on migrated tables through the `admin` database entry; only the session is supplied.
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

type Person = { tenantId: string; userId: string }
const ctx = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session }))

import { GET, PUT } from '@/app/api/merchant/content-plan/route'
import { PlanSettings } from '@/app/marketing/plans/plan-settings'

const ORIGIN = 'https://admin.neutral-host.test'

describe('posting plan shows the default frequency', () => {
  let tdb: TestDb
  let host: HTMLDivElement
  let root: Root | null = null
  let started = 0
  let pending = 0
  const people: Record<string, Person> = {}

  const send = async (path: string, init: RequestInit = {}): Promise<Response> => {
    const request = new Request(ORIGIN + path, {
      method: init.method ?? 'GET',
      headers: { 'content-type': 'application/json' },
      ...(typeof init.body === 'string' ? { body: init.body } : {}),
    })
    // The browser adds Origin itself; the DOM Request constructor drops it when a script passes it.
    request.headers.set('origin', ORIGIN)
    if (path === '/api/merchant/content-plan' && request.method === 'PUT') return PUT(request)
    if (path === '/api/merchant/content-plan' && request.method === 'GET') return GET()
    return new Response(null, { status: 404 })
  }
  const as = (who: string) => {
    const found = people[who]
    if (!found) throw new Error(who)
    ctx.session = found
  }
  /** Waits until every request the page made has been answered and drawn. */
  const settle = async () => {
    let quiet = 0
    for (let i = 0; i < 400; i += 1) {
      await act(async () => {
        await new Promise((r) => setTimeout(r, 10))
      })
      quiet = started > 0 && pending === 0 ? quiet + 1 : 0
      if (quiet >= 3) return
    }
    throw new Error(`page did not settle: ${host.textContent}`)
  }
  const close = async () => {
    const current = root
    root = null
    if (current) await act(async () => current.unmount())
    host?.remove()
  }
  const open = async (who: string, locale: 'en' | 'zh-CN' = 'en') => {
    await close()
    as(who)
    started = 0
    host = document.createElement('div')
    document.body.append(host)
    const next = createRoot(host)
    root = next
    await act(async () => next.render(h(PlanSettings, { locale })))
    await settle()
  }
  const field = <E extends HTMLElement>(selector: string): E => {
    const found = host.querySelector<E>(selector)
    if (!found) throw new Error(`${selector} is not on the page: ${host.textContent}`)
    return found
  }
  /** Everything the page says about one platform's field: its label, its placeholder and its description. */
  const said = (platform: string) => {
    const input = field<HTMLInputElement>(`#plan-${platform}`)
    const described = (input.getAttribute('aria-describedby') ?? '').split(' ').filter(Boolean)
    return [
      host.querySelector(`label[for="plan-${platform}"]`)?.textContent,
      input.getAttribute('placeholder'),
      ...described.map((id) => document.getElementById(id)?.textContent),
    ].join(' ')
  }
  const figures = () =>
    Object.fromEntries(
      ['FACEBOOK', 'INSTAGRAM', 'LINKEDIN', 'PINTEREST', 'YOUTUBE', 'TIKTOK', 'X', 'THREADS'].map((p) => [
        p,
        said(p)
          .match(/\d+(?:\s*[–-]\s*\d+)?/)?.[0]
          .replace(/\s*[–-]\s*/, '-') ?? null,
      ]),
    )
  const setting = async (who: string) => {
    as(who)
    return (await (await GET()).json()).setting
  }
  // V4.4 F2-02. It gives no figure for Threads, so the page must not make one up.
  const DEFAULTS = { FACEBOOK: '3', INSTAGRAM: '3', LINKEDIN: '2', PINTEREST: '5', YOUTUBE: '1-2', TIKTOK: '1-2', X: '3', THREADS: null }

  beforeAll(async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
      started += 1
      pending += 1
      try {
        return await send(input, init)
      } finally {
        pending -= 1
      }
    })
    tdb = await createTestDb()
    ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      const one = async (sql: string, params: unknown[]) => (await tx.query<{ id: string }>(`${sql} RETURNING id`, params)).rows[0]?.id ?? ''
      for (const slug of ['acme', 'other']) {
        const tenantId = await one(
          `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
           VALUES ($1, $1, $1, 'MY', 'lighting', '1.0', 'ACTIVE')`,
          [slug],
        )
        for (const role of ['EDITOR', 'SALES']) {
          const userId = await one('INSERT INTO user_account (email, display_name) VALUES ($1, $1)', [`${role.toLowerCase()}@${slug}.test`])
          await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')", [tenantId, userId, role])
          people[`${slug}:${role}`] = { tenantId, userId }
        }
      }
    })
  }, 120_000)

  afterEach(close)
  afterAll(async () => {
    vi.unstubAllGlobals()
    await tdb?.close()
  })

  it.each(['en', 'zh-CN'] as const)('%s: every blank field names its default', async (locale) => {
    await open('acme:EDITOR', locale)
    expect(field<HTMLInputElement>('#plan-FACEBOOK').value).toBe('')
    expect(figures()).toEqual(DEFAULTS)
  })

  it('shows the default as a hint only: saving blank fields stores no number of the merchant', async () => {
    as('other:EDITOR')
    const theirs = { weeklyFrequency: { FACEBOOK: 7 }, avoidTopics: [], blackoutDates: [] }
    expect((await send('/api/merchant/content-plan', { method: 'PUT', body: JSON.stringify(theirs) })).status).toBe(200)

    await open('acme:EDITOR')
    await act(async () => field<HTMLButtonElement>('button[type="submit"]').click())
    await settle()
    expect(field('[data-plan-status]').getAttribute('data-plan-status')).toBe('saved')
    expect(await setting('acme:EDITOR')).toEqual({ weeklyFrequency: {}, avoidTopics: [], blackoutDates: [] })
    // Another workspace's own number stays there and does not turn up here.
    expect(field<HTMLInputElement>('#plan-FACEBOOK').value).toBe('')
    expect(await setting('other:EDITOR')).toEqual(theirs)
  })

  it('a role without the right sees the refusal and no form', async () => {
    await open('acme:SALES')
    expect(host.querySelector('[role="alert"]')?.textContent).toBe('Your role cannot view or change the content plan. Ask a workspace owner.')
    expect(host.querySelector('#plan-FACEBOOK')).toBeNull()
  })
})
