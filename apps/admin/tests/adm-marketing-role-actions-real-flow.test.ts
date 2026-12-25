// @vitest-environment happy-dom
// H6-04 stop switch and the marketing tabs: nobody is offered a button that can only end in a refusal.
// The rendered components talk to the real route handlers on migrated tables through the `admin` database entry.
import { act, createElement as h, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

type Person = { tenantId: string; userId: string }
const ctx = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))

import * as pauseRoute from '@/app/api/automation/pause/route'
import * as grantsRoute from '@/app/api/merchant/automation/grants/route'
import * as planRoute from '@/app/api/merchant/content-plan/route'
import * as accountsRoute from '@/app/api/merchant/social-accounts/route'
import * as draftsRoute from '@/app/api/merchant/social-post-drafts/route'
import * as postsRoute from '@/app/api/merchant/social-posts/route'
import { AutomationKillSwitchCard } from '@/app/automation/automation-kill-switch'
import { OpsMarketingWorkbench } from '@/components/desktop/ops-marketing-workbench'

const ORIGIN = 'https://admin.neutral-host.test'
const ROUTES: Record<string, object> = {
  '/api/automation/pause': pauseRoute,
  '/api/merchant/automation/grants': grantsRoute,
  '/api/merchant/content-plan': planRoute,
  '/api/merchant/social-accounts': accountsRoute,
  '/api/merchant/social-post-drafts': draftsRoute,
  '/api/merchant/social-posts': postsRoute,
}
const PAUSE = '[data-kill-switch-action="open-confirm"]'
const RESUME = '[data-kill-switch-action="resume"]'

describe('marketing actions follow the role and the platform pause', () => {
  let tdb: TestDb
  let host: HTMLDivElement
  let root: Root | null = null
  let started = 0
  let pending = 0
  const people: Record<string, Person> = {}

  const send = async (path: string, init: RequestInit = {}): Promise<Response> => {
    const method = init.method ?? 'GET'
    const route = ROUTES[path.split('?')[0] as string] as Record<string, (req: Request) => Promise<Response>> | undefined
    const handler = route?.[method]
    if (!handler) return new Response(null, { status: route ? 405 : 404 })
    const request = new Request(ORIGIN + path, {
      method,
      headers: { 'content-type': 'application/json' },
      ...(typeof init.body === 'string' ? { body: init.body } : {}),
    })
    // The browser adds Origin itself; the DOM Request constructor drops it when a script passes it.
    request.headers.set('origin', ORIGIN)
    return handler(request)
  }
  const asPlatform = <R extends Record<string, unknown>>(sql: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<R>(sql, params)).rows
    })
  const as = (who: string) => {
    const found = people[who]
    if (!found) throw new Error(who)
    ctx.session = found
    return found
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
  const open = async (who: string, element: ReactElement) => {
    await close()
    as(who)
    started = 0
    host = document.createElement('div')
    document.body.append(host)
    const next = createRoot(host)
    root = next
    await act(async () => next.render(element))
    await settle()
  }
  const openCard = (who: string) => open(who, h(AutomationKillSwitchCard, { locale: 'en', live: true }))
  const openTab = (who: string, defaultTab: 'plans' | 'posts' | 'grants') => open(who, h(OpsMarketingWorkbench, { locale: 'en', defaultTab, live: true }))
  const has = (selector: string) => host.querySelector(selector) !== null
  const button = (name: string) => [...host.querySelectorAll('button')].some((b) => b.textContent?.trim() === name)
  const status = () => host.querySelector('[data-automation-status]')?.getAttribute('data-automation-status')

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
        for (const role of ['OWNER', 'EDITOR', 'SALES']) {
          const userId = await one('INSERT INTO user_account (email, display_name) VALUES ($1, $1)', [`${role.toLowerCase()}@${slug}.test`])
          await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')", [tenantId, userId, role])
          people[`${slug}:${role}`] = { tenantId, userId }
        }
      }
    })
  }, 120_000)

  beforeEach(async () => {
    await asPlatform('DELETE FROM automation_switch')
  })
  afterEach(close)
  afterAll(async () => {
    vi.unstubAllGlobals()
    await tdb?.close()
  })

  it.each(['acme:SALES', 'acme:EDITOR'])('stop switch: %s sees the state and who may change it, not a button that is refused', async (who) => {
    // The server refuses this role, so the button could only fail.
    as(who)
    expect((await send('/api/automation/pause', { method: 'PUT', body: '{"paused":true}' })).status).toBe(403)

    await openCard(who)
    expect(status()).toBe('running')
    expect({ pause: has(PAUSE), resume: has(RESUME) }).toEqual({ pause: false, resume: false })
    expect(host.textContent).toMatch(/owner or admin/i)

    as('acme:OWNER')
    expect((await send('/api/automation/pause', { method: 'PUT', body: '{"paused":true}' })).status).toBe(200)
    await openCard(who)
    expect(status()).toBe('paused')
    expect({ pause: has(PAUSE), resume: has(RESUME) }).toEqual({ pause: false, resume: false })
  })

  it('stop switch: an owner can still pause and resume, and another workspace is not affected', async () => {
    await openCard('acme:OWNER')
    expect(has(PAUSE)).toBe(true)
    expect((await send('/api/automation/pause', { method: 'PUT', body: '{"paused":true}' })).status).toBe(200)
    await openCard('other:OWNER')
    expect(status()).toBe('running')
    expect(has(PAUSE)).toBe(true)
    await openCard('acme:OWNER')
    expect(status()).toBe('paused')
    await act(async () => host.querySelector<HTMLButtonElement>(RESUME)?.click())
    await settle()
    expect(status()).toBe('running')
  })

  it('stop switch: a pause set by the platform says so and offers the owner no resume that would be refused', async () => {
    const { tenantId } = as('acme:OWNER')
    await asPlatform("INSERT INTO automation_switch (tenant_id, scope, paused_by_type, reason) VALUES ($1, 'ALL', 'PLATFORM', 'Account review in progress')", [
      tenantId,
    ])
    expect((await send('/api/automation/pause', { method: 'PUT', body: '{"paused":false}' })).status).toBe(409)

    await openCard('acme:OWNER')
    expect(status()).toBe('paused')
    expect(has(RESUME)).toBe(false)
    expect(host.textContent).toMatch(/by the platform/i)
    expect(host.textContent).toContain('Account review in progress')
    expect(host.textContent).not.toMatch(/until you resume/i)

    await openCard('other:OWNER')
    expect(status()).toBe('running')
    expect(host.textContent).not.toContain('Account review in progress')
  })

  it('marketing tabs: sales gets the refusal text without edit links or a stop button', async () => {
    await openTab('acme:SALES', 'posts')
    expect(host.textContent).toContain('Your role cannot view the content plan or posts.')
    expect({ write: has('a[href="/marketing/posts"]'), pause: button('Pause All Auto-Publishing') }).toEqual({ write: false, pause: false })

    await openTab('acme:SALES', 'plans')
    expect(host.textContent).toContain('Your role cannot view the content plan or posts.')
    expect(has('a[href="/marketing/plans"]')).toBe(false)

    await openTab('acme:SALES', 'grants')
    expect(button('Stop All Automation')).toBe(false)
  })

  it('marketing tabs: an editor keeps the edit links, an owner keeps every action', async () => {
    await openTab('acme:EDITOR', 'plans')
    expect(has('a[href="/marketing/plans"]')).toBe(true)
    await openTab('acme:EDITOR', 'posts')
    expect({ write: has('a[href="/marketing/posts"]'), pause: button('Pause All Auto-Publishing') }).toEqual({ write: true, pause: false })

    await openTab('acme:OWNER', 'posts')
    expect({ write: has('a[href="/marketing/posts"]'), pause: button('Pause All Auto-Publishing') }).toEqual({ write: true, pause: true })
    await openTab('acme:OWNER', 'grants')
    expect(button('Stop All Automation')).toBe(true)
  })
})
