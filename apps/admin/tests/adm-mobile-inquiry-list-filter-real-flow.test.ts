// @vitest-environment happy-dom
// D2-01 / D2-10 on the phone: the /inquiries list filters by each stored status and leads to the secure export.
// The list request goes through the real route handler against the migrated database.
import { randomUUID } from 'node:crypto'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

type Session = { tenantId: string; userId: string }

const ctx = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session, requireSession: async () => ctx.session }))

import { GET } from '@/app/api/merchant/inquiries/route'
import { MobileInquiriesLive } from '@/components/mobile/mobile-inquiries-live'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const ORIGIN = 'https://admin.neutral-host.test'
const LIST = '/api/merchant/inquiries'
const WINDOW = 100
const STATUSES = { NEW: 'New', IN_PROGRESS: 'In progress', QUOTED: 'Quoted', NEGOTIATING: 'Negotiating', WON: 'Won', LOST: 'Lost', SPAM: 'Spam' } as const

const WORDS = [
  { locale: 'en', won: 'Won', next: 'Next', more: 'Load more', added: '30 more inquiries loaded.' },
  { locale: 'zh-CN', won: '已成交', next: '下一页', more: '加载更多', added: '已再加载 30 条询盘。' },
]

describe('mobile inquiry list: status filter and export', () => {
  let tdb: TestDb
  let owner: Session
  let sales: Session
  let outsider: Session
  let root: Root | null = null
  let container: HTMLDivElement
  // what the page asked for, and a way to keep one answer back
  let requests: string[] = []
  let inFlight = 0
  let holdIf: ((url: URL) => boolean) | null = null
  let held: Array<() => void> = []
  let failIf: ((url: URL) => 'server_error' | 'offline' | null) | null = null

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
    const [user] = await sql<{ id: string }>('INSERT INTO user_account (email, display_name) VALUES ($1, $2) RETURNING id', [
      `${role.toLowerCase()}@${slug}.test`,
      `${slug} ${role}`,
    ])
    const session = { tenantId: tenant, userId: user?.id ?? '' }
    await sql(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')`, [session.tenantId, session.userId, role])
    return session
  }

  async function inquiry(who: Session, buyer: string, status: string, assignee: string | null = null): Promise<string> {
    const id = randomUUID()
    await sql(
      `INSERT INTO inquiry (id, tenant_id, channel, buyer_name, buyer_email, message, status, assignee_id)
       VALUES ($1, $2, 'MANUAL', $3, $4, 'Need 500 LED panels', $5, $6)`,
      [id, who.tenantId, buyer, `buyer-${id.slice(0, 8)}@lumen-trade.example`, status, assignee],
    )
    return id
  }

  beforeAll(async () => {
    tdb = await createTestDb()
    ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    owner = await member('filter-a', 'OWNER')
    sales = await member('filter-a', 'SALES', owner.tenantId)
    outsider = await member('filter-b', 'OWNER')
    await sql('UPDATE tenant SET sales_sees_own_inquiries_only = true WHERE id = $1', [owner.tenantId])
    for (const status of Object.keys(STATUSES)) await inquiry(owner, `Buyer ${status}`, status)
    await inquiry(owner, 'Buyer of sales', 'WON', sales.userId)
    await inquiry(outsider, 'Foreign buyer', 'WON')
    vi.stubGlobal('fetch', async (input: string | URL, init?: RequestInit) => {
      const url = new URL(String(input), ORIGIN)
      if (url.origin !== ORIGIN || url.pathname !== LIST || (init?.method ?? 'GET') !== 'GET') throw new Error(`unexpected request ${input}`)
      requests.push(String(input))
      const keepBack = holdIf?.(url) ?? false
      const failure = failIf?.(url) ?? null
      if (failure === 'offline') throw new TypeError('Failed to fetch')
      if (failure) return new Response('{"code":"internal"}', { status: 500, headers: { 'content-type': 'application/json' } })
      inFlight += 1
      try {
        const answer = await GET(new Request(url))
        if (keepBack) await untilReleased(init?.signal)
        return answer
      } finally {
        inFlight -= 1
      }
    })
  }, 120_000)

  /** Like a slow network: the answer waits for release(), and an aborted request rejects as in a browser. */
  function untilReleased(signal?: AbortSignal | null): Promise<void> {
    inFlight -= 1
    return new Promise<void>((resolve, reject) => {
      const resume = (finish: () => void) => () => {
        inFlight += 1
        finish()
      }
      const abort = resume(() => reject(new DOMException('aborted', 'AbortError')))
      if (signal?.aborted) return abort()
      signal?.addEventListener('abort', abort, { once: true })
      held.push(() => {
        if (signal?.aborted) return
        signal?.removeEventListener('abort', abort)
        resume(resolve)()
      })
    })
  }

  async function release() {
    const waiting = held
    held = []
    await act(async () => {
      for (const go of waiting) go()
    })
    await settle()
  }

  /** Waits until every answer that is not kept back has arrived and is drawn. */
  async function settle() {
    await vi.waitFor(async () => {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0))
      })
      expect(inFlight).toBe(0)
    })
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
  }

  afterEach(async () => {
    holdIf = null
    failIf = null
    held = []
    requests = []
    await act(async () => root?.unmount())
    root = null
    container?.remove()
  })

  afterAll(async () => {
    vi.unstubAllGlobals()
    await tdb?.close()
  })

  async function open(who: Session, pageSize = 50, locale = 'en') {
    ctx.session = who
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => root?.render(h(MobileInquiriesLive, { locale, pageSize })))
    await act(async () => container.querySelector<HTMLButtonElement>('[data-action="mobile-load-inquiries"]')?.click())
    await vi.waitFor(async () => {
      await act(async () => {})
      expect(container.querySelector('section[data-view-state="loaded"]')).not.toBeNull()
    })
  }

  const buyers = () =>
    Array.from(container.querySelectorAll('li a[href^="/inquiries/"]'))
      .map((a) => /Buyer [A-Z_]+|Buyer of sales|Foreign buyer/.exec(a.textContent ?? '')?.[0] ?? '?')
      .sort()

  /** Picks a status by its visible name, from a select or from a button. */
  async function pickStatus(label: string) {
    const option = Array.from(container.querySelectorAll('option')).find((o) => o.textContent?.trim() === label)
    const select = option?.closest('select')
    const button = Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.trim() === label)
    if (!(option && select) && !button) throw new Error(`the phone list has no "${label}" status filter`)
    await act(async () => {
      if (option && select) {
        select.value = option.value
        select.dispatchEvent(new Event('change', { bubbles: true }))
      } else button?.click()
    })
    await settle()
  }

  const shownIds = () =>
    Array.from(container.querySelectorAll('li a[href^="/inquiries/"]')).map((a) => /[0-9a-f-]{36}/.exec(a.getAttribute('href') ?? '')?.[0] ?? '?')

  /** The query parameter, whatever its name, that carries this status. */
  const statusParam = (url: URL, status: string) => [...url.searchParams].find(([, value]) => value.toUpperCase() === status)?.[0]
  const asksFor = (status: string) => (request: string) => statusParam(new URL(request, ORIGIN), status) !== undefined

  /** The requests the page itself sent for a status. */
  function requestsFor(status: string): string[] {
    const sent = requests.filter(asksFor(status))
    if (sent.length === 0) throw new Error(`picking ${status} never asked the server for it; requests: ${JSON.stringify(requests)}`)
    return sent
  }

  async function answerTo(who: Session, request: string) {
    ctx.session = who
    const response = await GET(new Request(new URL(request, ORIGIN)))
    const body = (await response.json()) as { items?: { id: string; status: string }[]; code?: string }
    return { status: response.status, code: body.code, items: body.items ?? [] }
  }

  /** An enabled button named like "Next" or "Load more"; paging within the loaded rows comes first. */
  function forwardButton(): HTMLButtonElement | undefined {
    const named = (pattern: RegExp) =>
      Array.from(container.querySelectorAll('button')).find(
        (b) => !b.disabled && !b.closest('[aria-hidden="true"]') && pattern.test(b.getAttribute('aria-label') ?? b.textContent ?? ''),
      )
    return named(/\bnext\b/i) ?? named(/\b(more|older)\b/i)
  }

  /** Goes forward until there is nothing more, or until stop() says so, and returns every inquiry seen. */
  async function goForward(stop: () => boolean = () => false): Promise<Set<string>> {
    const seen = new Set(shownIds())
    for (let step = 0; step < 60 && !stop(); step += 1) {
      const button = forwardButton()
      if (!button) break
      await act(async () => button.click())
      await settle()
      for (const id of shownIds()) seen.add(id)
    }
    return seen
  }

  /** `count` inquiries of one status, ten to a millisecond, as an import leaves them. */
  async function bulk(who: Session, status: string, count: number, daysAgo: number): Promise<string[]> {
    const rows = await sql<{ id: string }>(
      `INSERT INTO inquiry (tenant_id, channel, buyer_name, buyer_email, message, status, received_at)
       SELECT $1, 'MANUAL', $2 || ' ' || g, 'bulk-' || g || '@lumen-trade.example', 'Need 500 LED panels', $2,
              date_trunc('second', now()) - $4::int * interval '1 day' + g * interval '100 microseconds'
         FROM generate_series(1, $3::int) g RETURNING id`,
      [who.tenantId, status, count, daysAgo],
    )
    return rows.map((row) => row.id)
  }

  it.each(['QUOTED', 'NEGOTIATING', 'WON', 'LOST', 'SPAM'] as const)('shows only %s inquiries when that status is picked', async (status) => {
    await open(owner)
    expect(buyers()).toHaveLength(8)
    await pickStatus(STATUSES[status])
    expect(buyers()).toEqual(status === 'WON' ? ['Buyer WON', 'Buyer of sales'] : [`Buyer ${status}`])
  })

  it('keeps the own-only rule and the workspace boundary when filtering', async () => {
    await open(sales)
    await pickStatus('Won')
    expect(buyers()).toEqual(['Buyer of sales'])
    await act(async () => root?.unmount())
    container.remove()
    await open(outsider)
    await pickStatus('Won')
    expect(buyers()).toEqual(['Foreign buyer'])
  })

  it('links to the secure export with inquiries preselected', async () => {
    await open(owner)
    const link = Array.from(container.querySelectorAll('a')).find((a) => /export/i.test(a.textContent ?? ''))
    expect(link, 'an export link on the phone list').toBeDefined()
    expect(link?.getAttribute('href')).toBe('/dialogs/export-spam-product?scope=INQUIRIES_LEADS')
  })

  describe('with more inquiries than one answer holds', () => {
    let busy: Session
    let busySales: Session
    let oldQuoted: string
    let won: string[]
    let salesWon: string[]

    beforeAll(async () => {
      busy = await member('filter-busy', 'OWNER')
      busySales = await member('filter-busy', 'SALES', busy.tenantId)
      await sql('UPDATE tenant SET sales_sees_own_inquiries_only = true WHERE id = $1', [busy.tenantId])
      await bulk(busy, 'NEW', WINDOW, 1)
      won = await bulk(busy, 'WON', 130, 20)
      oldQuoted = (await bulk(busy, 'QUOTED', 1, 30))[0] ?? ''
      // one among the newest hundred, one behind them
      salesWon = [won[125] ?? '', won[3] ?? '']
      await sql('UPDATE inquiry SET assignee_id = $1 WHERE id = ANY($2::uuid[])', [busySales.userId, salesWon])
    }, 60_000)

    it('asks the server for the picked status and shows an inquiry older than the newest hundred', async () => {
      await open(busy)
      expect(requests).toEqual([LIST])
      await pickStatus('Quoted')
      expect(shownIds()).toEqual([oldQuoted])
      expect(requestsFor('QUOTED')).toHaveLength(1)
    })

    it('goes back to every status after a status was picked', async () => {
      await open(busy)
      const before = shownIds()
      await pickStatus('Quoted')
      expect(shownIds()).toEqual([oldQuoted])
      await pickStatus('All statuses')
      expect(shownIds()).toEqual(before)
    })

    it('reaches every inquiry of a status that has more than a hundred', async () => {
      await open(busy, 10)
      await pickStatus('Won')
      const seen = await goForward()
      expect(seen.size).toBe(won.length)
      expect([...seen].sort()).toEqual([...won].sort())
    })

    it('gives own-only sales and another workspace none of those rows, on the first and on later requests', async () => {
      await open(busy, 10)
      await pickStatus('Won')
      await goForward()
      const sent = requestsFor('WON')
      expect(sent.length, 'requests needed for 130 won inquiries').toBeGreaterThan(1)
      const foreign = new Set<string>()
      const own = new Set<string>()
      for (const request of sent) {
        const forSales = await answerTo(busySales, request)
        expect(forSales.status).toBe(200)
        for (const item of forSales.items) own.add(item.id)
        const forOutsider = await answerTo(outsider, request)
        expect(forOutsider.status).toBe(200)
        for (const item of forOutsider.items) foreign.add(item.id)
      }
      expect([...own].sort()).toEqual([...salesWon].sort())
      expect([...foreign].filter((id) => won.includes(id))).toEqual([])
      // the outsider still gets the one won inquiry of its own workspace
      expect((await answerTo(outsider, sent[0] ?? '')).items.map((item) => item.status)).toEqual(['WON'])
    })

    it.each(['NOT_A_STATUS', "WON' OR '1'='1", '%'])('refuses or ignores the status value %s', async (value) => {
      await open(busy)
      await pickStatus('Won')
      const url = new URL(requestsFor('WON')[0] ?? '', ORIGIN)
      url.searchParams.set(statusParam(url, 'WON') ?? '', value)
      const answer = await answerTo(busy, url.href)
      if (answer.status === 400) {
        expect(answer.code).toBe('invalid_input')
        return
      }
      expect(answer.status).toBe(200)
      expect(answer.items.map((item) => item.id)).toEqual((await answerTo(busy, LIST)).items.map((item) => item.id))
    })

    it('keeps the later choice when the answer to an earlier choice arrives last', async () => {
      await open(busy)
      holdIf = (url) => asksFor('WON')(url.href)
      await pickStatus('Won')
      requestsFor('WON')
      await pickStatus('Quoted')
      expect(shownIds()).toEqual([oldQuoted])
      await release()
      expect(shownIds()).toEqual([oldQuoted])
    })

    it('keeps the choice when an earlier refresh answers last', async () => {
      await open(busy)
      holdIf = (url) => url.search === ''
      await act(async () => container.querySelector<HTMLButtonElement>('[data-action="mobile-load-inquiries"]')?.click())
      await settle()
      expect(requests).toEqual([LIST, LIST])
      await pickStatus('Quoted')
      expect(shownIds()).toEqual([oldQuoted])
      await release()
      expect(shownIds()).toEqual([oldQuoted])
    })

    it('does not add late further rows of the earlier status to the later choice', async () => {
      await open(busy, 10)
      await pickStatus('Won')
      requestsFor('WON')
      let further = 0
      holdIf = (url) => {
        if (!asksFor('WON')(url.href)) return false
        further += 1
        return true
      }
      await goForward(() => further > 0)
      expect(further, 'a further request for won inquiries').toBeGreaterThan(0)
      await pickStatus('Quoted')
      await release()
      expect(shownIds()).toEqual([oldQuoted])
      expect(forwardButton(), 'nothing further for a single quoted inquiry').toBeUndefined()
    })

    // The newest won inquiry is "WON 130", so row number n of the list is "WON <131 - n>".
    const wonRow = (n: number) => `WON ${131 - n}`
    const wonRows = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => wonRow(from + i))
    /** The buyer name on a card, read from the element that holds only the name. */
    const nameOn = (card: Element | null) =>
      Array.from(card?.querySelectorAll('*') ?? [])
        .find((node) => /^WON \d+$/.test(node.textContent?.trim() ?? ''))
        ?.textContent?.trim() ?? '?'
    const shownNames = () => Array.from(container.querySelectorAll('li a[href^="/inquiries/"]')).map(nameOn)
    const buttonNamed = (label: string) => Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.trim() === label)
    const texts = (role: string) =>
      Array.from(container.querySelectorAll(`[role="${role}"]`))
        .map((node) => node.textContent?.trim() ?? '')
        .filter(Boolean)

    async function press(label: string) {
      const button = buttonNamed(label)
      if (!button || button.disabled) throw new Error(`no enabled "${label}" button`)
      button.focus()
      await act(async () => button.click())
      await settle()
    }

    /** Opens the won inquiries and turns to the last page of the first hundred. */
    async function openLastWonPage(words: (typeof WORDS)[number], pageSize: number) {
      await open(busy, pageSize, words.locale)
      await pickStatus(words.won)
      for (let page = 1; page < Math.ceil(WINDOW / pageSize); page += 1) await press(words.next)
    }

    function expectRow101InFocus() {
      expect(shownNames()).toContain(wonRow(101))
      expect(document.activeElement?.tagName).toBe('A')
      expect(nameOn(document.activeElement)).toBe(wonRow(101))
    }

    describe.each(WORDS)('loading more in $locale', (words) => {
      it.each([
        { pageSize: 10, before: wonRows(91, 100), after: wonRows(101, 110) },
        // the last page still has room, so the new rows follow the old ones on it
        { pageSize: 30, before: wonRows(91, 100), after: wonRows(91, 120) },
      ])('shows, focuses and announces the first new row with $pageSize rows a page', async ({ pageSize, before, after }) => {
        await openLastWonPage(words, pageSize)
        expect(shownNames()).toEqual(before)
        expect(texts('status')).toEqual([])
        await press(words.more)
        expect(shownNames()).toEqual(after)
        expectRow101InFocus()
        expect(texts('status')).toEqual([words.added])
      })

      it.each(['server_error', 'offline'] as const)('keeps the rows and names the button to press after a failure (%s)', async (failure) => {
        await openLastWonPage(words, 10)
        let failed = 0
        failIf = () => {
          failed += 1
          return failure
        }
        await press(words.more)
        expect(failed).toBe(1)
        expect(shownNames()).toEqual(wonRows(91, 100))
        expect(texts('status')).toEqual([])
        const alerts = texts('alert')
        expect(alerts).toHaveLength(1)
        expect(alerts[0]).toContain(words.more)
        for (const button of container.querySelectorAll('button')) {
          const label = button.textContent?.trim() ?? ''
          if (label !== words.more) expect(alerts[0]).not.toContain(label)
        }

        failIf = null
        await press(words.more)
        expect(texts('alert')).toEqual([])
        expect(shownNames()).toEqual(wonRows(101, 110))
        expectRow101InFocus()
        expect(texts('status')).toEqual([words.added])
      })
    })

    it('answers the home summary status "unreplied" with the whole list', async () => {
      const whole = await answerTo(busy, LIST)
      const unreplied = await answerTo(busy, `${LIST}?status=unreplied`)
      expect(unreplied.status).toBe(200)
      expect(unreplied.items).toHaveLength(WINDOW)
      expect(unreplied.items).toEqual(whole.items)
      // a workspace with one inquiry of each status gets every one of them, not only the new ones
      const mixed = await answerTo(owner, `${LIST}?status=unreplied`)
      expect(mixed.status).toBe(200)
      expect(new Set(mixed.items.map((item) => item.status))).toEqual(new Set(Object.keys(STATUSES)))
      expect(mixed.items).toHaveLength(8)
      expect((await answerTo(outsider, `${LIST}?status=unreplied`)).items).toHaveLength(1)
    })

    it('refuses a cursor with the year 0000', async () => {
      const cursor = (year: string) => `${LIST}?status=WON&after=${year}-01-01T00:00:00.000000Z_${won[0]}`
      const refused = await answerTo(busy, cursor('0000'))
      expect(refused.status).toBe(400)
      expect(refused.code).toBe('invalid_input')
      // the same cursor with a real year is accepted
      const accepted = await answerTo(busy, cursor('2999'))
      expect(accepted.status).toBe(200)
      expect(accepted.items).toHaveLength(WINDOW)
    })
  })
})
