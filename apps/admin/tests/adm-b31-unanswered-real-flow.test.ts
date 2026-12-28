// @vitest-environment happy-dom
// D-84: the unanswered count on home and the list it opens are the same, on a phone and on a desktop.
import { act, type ComponentType, createElement as h, isValidElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const ctx = vi.hoisted(() => ({ getDb: vi.fn(), session: { tenantId: '', userId: '' } }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ({ ...ctx.session }), requireSession: async () => ({ ...ctx.session }) }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh() {}, push() {}, replace() {} }), usePathname: () => '/inquiries' }))
vi.mock('next-intl/server', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getLocale: async () => 'en',
  getTranslations: async () => (key: string) => key,
}))
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: { children: ReactNode }) => children }))
vi.mock('@/components/enforcement-notices', () => ({ EnforcementNotices: () => null }))

import { GET as inbox } from '@/app/api/merchant/inquiries/route'
import InquiriesPage from '@/app/inquiries/page'
import HomePage from '@/app/page'
import { SalesInquiriesDesktop } from '@/components/desktop/sales-inquiries'
import { MobileHomeWorklist } from '@/components/mobile/mobile-home-worklist'
import { MobileInquiriesLive } from '@/components/mobile/mobile-inquiries-live'
import { loadAdminHomeLiveSnapshot } from '@/server/home-dashboard-pg'

const uid = (n: number) => `31000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [TENANT, OWNER, SALES] = [uid(1), uid(2), uid(3)]
const [MINE, OTHERS, ANSWERED, QUOTED] = [uid(10), uid(11), uid(12), uid(13)]

describe('D-84 unanswered inquiries', () => {
  let tdb: TestDb
  let root: Root | null = null
  const asked: string[] = []

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    tdb = await createTestDb()
    ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    await tdb.admin.transaction(async (tx) => {
      await tx.query('ALTER TABLE inquiry DISABLE TRIGGER USER')
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(`SELECT set_config('app.staff_id', '00000000-0000-4000-8000-000000000000', true), set_config('app.access_reason', 'seed a test', true)`)
      for (const [id, name] of [
        [OWNER, 'o'],
        [SALES, 's'],
      ])
        await tx.query(`INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, 'S')`, [id, `${name}@b31.test`])
      await tx.query(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, sales_sees_own_inquiries_only) VALUES ($1, 'b31', 'A Co', '甲', 'CN', true)`,
        [TENANT],
      )
      await tx.query(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE'), ($1, $3, 'SALES', 'ACTIVE')`, [
        TENANT,
        OWNER,
        SALES,
      ])
      for (const [id, name, status, assignee, replied] of [
        [MINE, 'Mine Open', 'NEW', SALES, null],
        [OTHERS, 'Other Open', 'IN_PROGRESS', OWNER, null],
        [ANSWERED, 'Answered Buyer', 'IN_PROGRESS', SALES, '2026-12-02T00:00:00Z'],
        [QUOTED, 'Quoted Buyer', 'QUOTED', SALES, null],
      ])
        await tx.query(
          `INSERT INTO inquiry (id, tenant_id, channel, message, buyer_name, status, assignee_id, first_replied_at) VALUES ($1, $2, 'WEB_FORM', 'm', $3, $4, $5, $6)`,
          [id, TENANT, name, status, assignee, replied],
        )
      await tx.query('RESET ROLE')
      await tx.query('ALTER TABLE inquiry ENABLE TRIGGER USER')
    })
  }, 180_000)
  afterAll(() => tdb?.close())
  afterEach(async () => {
    await act(async () => root?.unmount())
    root = null
    document.body.innerHTML = ''
    window.history.replaceState(null, '', '/')
    vi.unstubAllGlobals()
  })

  function stubFetch() {
    asked.length = 0
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('fetch', async (url: string) => {
      if (!url.startsWith('/api/merchant/inquiries')) return Response.json({ code: 'not_found' }, { status: 404 })
      asked.push(url)
      return inbox(new Request(`http://admin.test${url}`))
    })
  }

  /** The component the page renders, with the props the server gave it. */
  async function fromPage(component: unknown, params: Record<string, string>) {
    const tree = await InquiriesPage({ searchParams: Promise.resolve(params) })
    let found: Record<string, unknown> | null = null
    const walk = (node: unknown) => {
      if (Array.isArray(node)) return node.forEach(walk)
      if (!isValidElement(node)) return
      if (node.type === component) found = node.props as Record<string, unknown>
      walk((node.props as { children?: unknown }).children)
    }
    walk(tree)
    return found as unknown as Record<string, unknown>
  }

  async function mount(component: unknown, props: Record<string, unknown>) {
    const host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
    await act(async () => root?.render(h(component as ComponentType<Record<string, unknown>>, props)))
    return host
  }
  const settle = (check: () => void) =>
    vi.waitFor(async () => {
      await act(async () => {})
      check()
    }, 10_000)
  const click = (selector: string) => act(async () => document.querySelector<HTMLButtonElement>(selector)?.click())

  it('the home page and the phone worklist open the unanswered list', async () => {
    ctx.session = { tenantId: TENANT, userId: OWNER }
    const host = document.createElement('div')
    host.innerHTML = renderToStaticMarkup((await HomePage()) as never)
    expect(host.querySelector('a[href="/inquiries?status=unreplied"]')).not.toBeNull()

    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('fetch', async () => Response.json({ counts: { unreplied: 2 }, items: [] }))
    const phone = await mount(MobileHomeWorklist, { locale: 'en', autoLoad: true })
    await settle(() => expect(phone.querySelector('a[href="/inquiries?status=unreplied"]')).not.toBeNull())
  }, 60_000)

  it('the count equals the list, also for a sales member who sees only their own', async () => {
    for (const [userId, ids] of [
      [OWNER, [MINE, OTHERS]],
      [SALES, [MINE]],
    ] as const) {
      ctx.session = { tenantId: TENANT, userId }
      const snapshot = await loadAdminHomeLiveSnapshot(createEntryDb(tdb.appDriver, 'admin'), ctx.session)
      expect(snapshot?.todos.unrepliedInquiries).toBe(ids.length)
      const body = (await (await inbox(new Request('http://admin.test/api/merchant/inquiries?unanswered=1'))).json()) as {
        items: { id: string }[]
        total: number
      }
      expect(body.items.map((r) => r.id).sort()).toEqual([...ids].sort())
      expect(body.total).toBe(ids.length)
    }
  }, 60_000)

  it('a phone reads only the unanswered ones, says so, and can remove the filter', async () => {
    ctx.session = { tenantId: TENANT, userId: OWNER }
    window.history.replaceState(null, '', '/inquiries?status=unreplied')
    ;(window as unknown as { happyDOM: { setViewport: (v: { width: number }) => void } }).happyDOM.setViewport({ width: 390 })
    const props = await fromPage(MobileInquiriesLive, { status: 'unreplied' })
    stubFetch()
    const host = await mount(MobileInquiriesLive, props)
    await settle(() => expect(host.textContent).toContain('Mine Open'))
    expect(host.textContent).not.toContain('Answered Buyer')
    expect(host.querySelector('[data-unanswered-filter]')?.textContent).toContain('Unanswered')

    await click('[data-action="mobile-load-inquiries"]')
    await settle(() => expect(asked).toHaveLength(2))
    expect(asked.every((url) => url.includes('unanswered=1'))).toBe(true)
    await settle(() => expect(host.textContent).toContain('Mine Open'))
    await click('[data-action="remove-unanswered"]')
    await settle(() => expect(host.textContent).toContain('Answered Buyer'))
    expect(host.querySelector('[data-unanswered-filter]')).toBeNull()
    expect(window.location.search).toBe('')
  }, 60_000)

  it('the desktop keeps the filter over a search and can remove it', async () => {
    ctx.session = { tenantId: TENANT, userId: OWNER }
    window.history.replaceState(null, '', '/inquiries?status=unreplied')
    ;(window as unknown as { happyDOM: { setViewport: (v: { width: number }) => void } }).happyDOM.setViewport({ width: 1440 })
    const props = await fromPage(SalesInquiriesDesktop, { status: 'unreplied' })
    stubFetch()
    const host = await mount(SalesInquiriesDesktop, props)
    expect(host.querySelector('[data-unanswered-filter]')?.textContent).toContain('Unanswered')
    expect(host.textContent).not.toContain('Answered Buyer')
    // the server rendered the list: only the selected inquiry is read
    expect(asked.filter((url) => /inquiries(\?|$)/.test(url))).toEqual([])

    await act(async () => host.querySelector<HTMLFormElement>('[data-inbox-search] form')?.requestSubmit())
    await settle(() => expect(asked.filter((url) => /inquiries(\?|$)/.test(url)).at(-1)).toContain('unanswered=1'))
    await settle(() => expect(host.textContent).toContain('Mine Open'))
    expect(host.textContent).not.toContain('Answered Buyer')
    expect(window.location.search).toBe('?status=unreplied')

    await click('[data-action="remove-unanswered"]')
    await settle(() => expect(host.textContent).toContain('Answered Buyer'))
    expect(asked.filter((url) => /inquiries(\?|$)/.test(url)).at(-1)).toBe('/api/merchant/inquiries')
    expect(window.location.search).toBe('')
  }, 60_000)
})
