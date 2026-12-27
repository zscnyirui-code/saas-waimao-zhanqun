// @vitest-environment happy-dom
// D2-01 / D2-10 on the phone: /inquiries filters by each stored status over every inquiry (with the server search and
// paging) and leads members who may export to the secure export. Real route, page and component on migrated PGlite.
import { randomUUID } from 'node:crypto'
import { act, createElement as h, isValidElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { inquiryMachine } from '../../../packages/core/src/state-machines.ts'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

type Session = { tenantId: string; userId: string }

const ctx = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session, requireSession: async () => ctx.session }))
vi.mock('next-intl/server', async (original) => ({
  ...(await original<object>()),
  getLocale: async () => 'en',
  getTranslations: async () => (key: string) => key,
}))

import { GET } from '@/app/api/merchant/inquiries/route'
import InquiriesPage from '@/app/inquiries/page'
import { MobileInquiriesLive, type MobileInquiriesLiveProps } from '@/components/mobile/mobile-inquiries-live'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const LIST = '/api/merchant/inquiries'
const EXPORT = '/dialogs/export-spam-product?scope=INQUIRIES_LEADS'
const LABELS = {
  en: { NEW: 'New', IN_PROGRESS: 'In progress', QUOTED: 'Quoted', NEGOTIATING: 'Negotiating', WON: 'Won', LOST: 'Lost', SPAM: 'Spam' },
  'zh-CN': { NEW: '新询盘', IN_PROGRESS: '处理中', QUOTED: '已报价', NEGOTIATING: '议价中', WON: '已成交', LOST: '已流失', SPAM: '垃圾询盘' },
} as Record<'en' | 'zh-CN', Record<string, string>>

describe('phone inquiry list: status filter and export', () => {
  let tdb: TestDb
  let owner: Session
  let sales: Session
  let viewer: Session
  let outsider: Session
  let busy: Session
  let root: Root | null = null
  let container: HTMLDivElement
  let requests: string[] = []
  let inFlight = 0

  const sql = <T extends Record<string, unknown>>(text: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(text, params)).rows
    })

  async function member(slug: string, role: string, tenantId?: string): Promise<Session> {
    let tenant = tenantId
    if (!tenant) {
      const [row] = await sql<{ id: string }>(
        `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $1, $1, 'US', 'lighting', '1.0', 'ACTIVE') RETURNING id`,
        [slug],
      )
      tenant = row?.id ?? ''
    }
    const [user] = await sql<{ id: string }>('INSERT INTO user_account (email, display_name) VALUES ($1, $1) RETURNING id', [
      `${role.toLowerCase()}@${slug}.test`,
    ])
    const session = { tenantId: tenant, userId: user?.id ?? '' }
    await sql(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')`, [session.tenantId, session.userId, role])
    return session
  }

  const inquiry = (who: Session, buyer: string, status: string, assignee: string | null = null, daysAgo = 1) =>
    sql(
      `INSERT INTO inquiry (id, tenant_id, channel, buyer_name, message, status, assignee_id, received_at)
       VALUES ($1, $2, 'MANUAL', $3, 'Need LED panels', $4, $5, now() - $6::int * interval '1 day')`,
      [randomUUID(), who.tenantId, buyer, status, assignee, daysAgo],
    )

  /** What the database holds, to compare the screen with */
  const stored = async (who: Session, status: string, assignee?: string) =>
    (
      await sql<{ id: string }>(
        `SELECT id FROM inquiry WHERE tenant_id = $1 AND status = $2 AND ($3::uuid IS NULL OR assignee_id = $3) ORDER BY received_at DESC, id DESC`,
        [who.tenantId, status, assignee ?? null],
      )
    ).map((r) => r.id)

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    tdb = await createTestDb()
    ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    owner = await member('phone-a', 'OWNER')
    sales = await member('phone-a', 'SALES', owner.tenantId)
    viewer = await member('phone-a', 'VIEWER', owner.tenantId)
    outsider = await member('phone-b', 'OWNER')
    await sql('UPDATE tenant SET sales_sees_own_inquiries_only = true WHERE id = $1', [owner.tenantId])
    for (const status of inquiryMachine.states) await inquiry(owner, `Buyer ${status}`, status)
    await inquiry(owner, 'Sales own buyer', 'WON', sales.userId)
    await inquiry(outsider, 'Foreign buyer', 'NEW')
    // 200 newer inquiries fill the first page; the 201 quoted ones are all older than it
    busy = await member('phone-busy', 'OWNER')
    await sql(
      `INSERT INTO inquiry (tenant_id, channel, buyer_name, message, status, received_at)
       SELECT $1, 'MANUAL', CASE WHEN g <= 200 THEN 'Fresh ' || g ELSE 'Old ' || g END, 'Need LED panels',
              CASE WHEN g <= 200 THEN 'NEW' ELSE 'QUOTED' END, now() - g * interval '1 hour'
         FROM generate_series(1, 401) g`,
      [busy.tenantId],
    )
    vi.stubGlobal('fetch', async (input: string | URL) => {
      const url = new URL(String(input), 'https://admin.neutral-host.test')
      if (url.pathname !== LIST) throw new Error(`unexpected request ${input}`)
      requests.push(String(input))
      inFlight += 1
      try {
        return await GET(new Request(url))
      } finally {
        inFlight -= 1
      }
    })
  }, 120_000)

  afterEach(async () => {
    await act(async () => root?.unmount())
    root = null
    container?.remove()
    requests = []
    window.history.replaceState(null, '', '/inquiries')
  })

  afterAll(async () => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  async function settle() {
    await vi.waitFor(async () => {
      await act(async () => new Promise((resolve) => setTimeout(resolve, 0)))
      expect(inFlight).toBe(0)
      expect(container.querySelector('[data-view-state="loading"]')).toBeNull()
    })
  }

  async function mount(who: Session, props: Partial<MobileInquiriesLiveProps> = {}) {
    ctx.session = who
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => root?.render(h(MobileInquiriesLive, { locale: 'en', pageSize: 200, ...props })))
  }

  const click = async (element: Element | null | undefined) => {
    if (!(element instanceof HTMLElement)) throw new Error('control not found')
    await act(async () => element.click())
    await settle()
  }
  const load = () => click(container.querySelector('[data-action="mobile-load-inquiries"]'))

  async function pick(value: string) {
    const select = container.querySelector<HTMLSelectElement>('select[data-inbox-status]')
    if (!select) throw new Error('the phone list has no status filter')
    await act(async () => {
      select.value = value
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await settle()
  }

  async function search(term: string) {
    const input = container.querySelector<HTMLInputElement>('input[type="search"]')
    if (!input) throw new Error('no search field')
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, term)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => input.form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
    await settle()
  }

  const shownIds = () => Array.from(container.querySelectorAll('li a[href^="/inquiries/"]'), (a) => a.getAttribute('href')?.split('/').pop() ?? '')
  const countLine = () => container.querySelector('[data-status-count]')?.textContent ?? null

  describe.each(['en', 'zh-CN'] as const)('in %s', (locale) => {
    it('offers every stored status and shows what the database holds for it, with its count', async () => {
      await mount(owner, { locale })
      await load()
      const options = Array.from(container.querySelectorAll('select[data-inbox-status] option'))
      expect(options.slice(1).map((o) => [o.getAttribute('value'), o.textContent])).toEqual([
        ...inquiryMachine.states.map((s) => [s, LABELS[locale][s]]),
        // held for review: its own entry, never listed under spam
        ['QUARANTINED', locale === 'en' ? 'Quarantined' : '待复核（已隔离）'],
      ])
      for (const status of inquiryMachine.states) {
        await pick(status)
        const expected = await stored(owner, status)
        expect(shownIds()).toEqual(expected)
        expect(countLine()).toBe(
          locale === 'en' ? `${expected.length} with status "${LABELS.en[status]}".` : `“${LABELS['zh-CN'][status]}”状态共 ${expected.length} 条。`,
        )
      }
      await pick('')
      expect(shownIds()).toHaveLength(8)
      expect(countLine()).toBeNull()
    })
  })

  it('finds a status among inquiries older than the loaded page, and pages through it', async () => {
    await mount(busy)
    await load()
    expect(container.textContent).not.toContain('Old ')
    // from the second page of everything, a status starts at its own first page
    await click(container.querySelector('[data-action="inbox-older"]'))
    await pick('QUOTED')
    const expected = await stored(busy, 'QUOTED')
    expect(requests.at(-1)).toBe(`${LIST}?status=QUOTED`)
    expect(shownIds()).toEqual(expected.slice(0, 200))
    expect(countLine()).toBe('201 with status "Quoted".')
    await click(container.querySelector('[data-action="inbox-older"]'))
    expect(requests.at(-1)).toBe(`${LIST}?status=QUOTED&page=2`)
    expect(shownIds()).toEqual(expected.slice(200))
    await load()
    expect(shownIds()).toEqual(expected.slice(200))
    expect(Object.fromEntries(new URLSearchParams(window.location.search))).toEqual({ page: '2', status: 'QUOTED' })
    // a reload, or coming back from an inquiry, returns to the same status and page by itself
    await act(async () => root?.unmount())
    container.remove()
    await mount(busy)
    await settle()
    expect(requests.at(-1)).toBe(`${LIST}?status=QUOTED&page=2`)
    expect(container.querySelector<HTMLSelectElement>('select[data-inbox-status]')?.value).toBe('QUOTED')
    expect(shownIds()).toEqual(expected.slice(200))
  }, 60_000)

  const tab = (name: string) => Array.from(container.querySelectorAll('[role="tab"]')).find((t) => t.textContent === name)

  it('restores the status with the search, and forgets it once it is dropped', async () => {
    await mount(owner)
    await load()
    await pick('WON')
    await search('Sales own')
    await act(async () => root?.unmount())
    container.remove()
    await mount(owner)
    await settle()
    expect(requests.at(-1)).toBe(`${LIST}?q=Sales+own&status=WON`)
    expect(container.querySelector<HTMLSelectElement>('select[data-inbox-status]')?.value).toBe('WON')
    expect(shownIds()).toEqual(await stored(owner, 'WON', sales.userId))
    await pick('')
    expect(window.location.search).toBe('?q=Sales+own')
    await pick('WON')
    await click(tab('New'))
    expect(window.location.search).toBe('?q=Sales+own')
  })

  it('does not take another status value of the address for a stored status', async () => {
    window.history.replaceState(null, '', '/inquiries?status=unreplied')
    await mount(owner)
    expect(requests).toEqual([])
    await load()
    expect(requests).toEqual([LIST])
    expect(window.location.search).toBe('?status=unreplied')
  })

  it.each(['New', 'In progress'])('reads what the next tab needs after a refresh on "%s"', async (name) => {
    await mount(owner)
    await load()
    for (const next of ['All', 'Mine', name === 'New' ? 'In progress' : 'New']) {
      await click(tab(name))
      await load()
      await click(tab(next))
      const statuses: Record<string, string[]> = { All: [...inquiryMachine.states], New: ['NEW'], 'In progress': ['IN_PROGRESS', 'QUOTED', 'NEGOTIATING'] }
      const wanted = statuses[next]
      // the owner has none assigned
      expect(shownIds()).toHaveLength(wanted ? wanted.length + (wanted.includes('WON') ? 1 : 0) : 0)
    }
  })

  it('does not keep the rows of a refresh that was still on its way when the tab changed', async () => {
    await mount(owner)
    await load()
    await click(tab('New'))
    await act(async () => container.querySelector<HTMLButtonElement>('[data-action="mobile-load-inquiries"]')?.click())
    await click(tab('All'))
    expect(shownIds()).toHaveLength(8)
  })

  it('combines the status with the search, says when nothing matches, and a tab drops the status', async () => {
    await mount(owner)
    await load()
    await pick('WON')
    await search('Sales own')
    expect(requests.at(-1)).toBe(`${LIST}?q=Sales+own&status=WON`)
    expect(shownIds()).toEqual(await stored(owner, 'WON', sales.userId))
    expect(countLine()).toBe('1 with status "Won".')
    await pick('LOST')
    expect(shownIds()).toEqual([])
    expect(countLine()).toBe('0 with status "Lost".')
    expect(container.querySelector('[data-view-state="empty"] h2')?.textContent).toBe('No inquiries match this filter')
    await click(Array.from(container.querySelectorAll('[role="tab"]')).find((tab) => tab.textContent === 'All'))
    expect(container.querySelector<HTMLSelectElement>('select[data-inbox-status]')?.value).toBe('')
    expect(requests.at(-1)).toBe(`${LIST}?q=Sales+own`)
    expect(shownIds()).toHaveLength(1)
  })

  it('keeps the own-only rule and the workspace boundary', async () => {
    await mount(sales)
    await load()
    await pick('WON')
    expect(shownIds()).toEqual(await stored(owner, 'WON', sales.userId))
    expect(countLine()).toBe('1 with status "Won".')
    await pick('NEW')
    expect(shownIds()).toEqual([])
    await act(async () => root?.unmount())
    container.remove()
    await mount(outsider)
    await load()
    await pick('WON')
    expect(shownIds()).toEqual([])
    await pick('NEW')
    expect(shownIds()).toEqual(await stored(outsider, 'NEW'))
  })

  /** The props the real page gives the phone list */
  async function phoneProps(who: Session): Promise<MobileInquiriesLiveProps> {
    ctx.session = who
    const find = (node: ReactNode): MobileInquiriesLiveProps | undefined => {
      if (Array.isArray(node)) return node.map(find).find(Boolean)
      if (!isValidElement<{ children?: ReactNode }>(node)) return undefined
      return node.type === MobileInquiriesLive ? (node.props as MobileInquiriesLiveProps) : find(node.props.children)
    }
    const props = find(await InquiriesPage({ searchParams: Promise.resolve({}) }))
    if (!props) throw new Error('the page has no phone list')
    return props
  }

  it('leads a member with inquiry.export to the secure export, and nobody else', async () => {
    for (const [who, allowed] of [
      [owner, true],
      [sales, false],
      [viewer, false],
    ] as const) {
      const props = await phoneProps(who)
      await mount(who, props)
      await load()
      expect(container.querySelector(`a[href="${EXPORT}"]`) !== null).toBe(allowed)
      await act(async () => root?.unmount())
      root = null
      container.remove()
    }
  })

  it('offers no export unless told the member may', async () => {
    await mount(owner)
    await load()
    expect(container.querySelector(`a[href="${EXPORT}"]`)).toBeNull()
  })
})
