// @vitest-environment happy-dom
// D2-04 / D2-09 on the phone: "Assign to teammate" gives the inquiry to the chosen colleague, never silently to yourself.
// The page's requests go through the real route handlers against the migrated database.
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

import { POST as assign } from '@/app/api/merchant/inquiries/[inquiryId]/assign/route'
import { GET as readCollaboration } from '@/app/api/merchant/inquiries/[inquiryId]/collaboration/route'
import { GET } from '@/app/api/merchant/inquiries/[inquiryId]/route'
import { MobileInquiryDetail } from '@/components/mobile/mobile-inquiry-detail'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const ORIGIN = 'https://admin.neutral-host.test'

describe('mobile inquiry detail: assign to teammate', () => {
  let tdb: TestDb
  let owner: Session
  let sales: Session
  let other: Session
  let outsider: Session
  let root: Root | null = null
  let container: HTMLDivElement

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

  async function inquiry(assignee: string): Promise<string> {
    const id = randomUUID()
    await sql(
      `INSERT INTO inquiry (id, tenant_id, channel, buyer_name, buyer_email, message, status, assignee_id)
       VALUES ($1, $2, 'MANUAL', 'Elena', $3, 'Need 500 LED panels', 'IN_PROGRESS', $4)`,
      [id, owner.tenantId, `buyer-${id.slice(0, 8)}@lumen-trade.example`, assignee],
    )
    return id
  }

  const assignee = async (id: string) => (await sql<{ assignee_id: string }>('SELECT assignee_id FROM inquiry WHERE id = $1', [id]))[0]?.assignee_id
  const assignEvents = async (id: string) => (await sql(`SELECT id FROM inquiry_event WHERE inquiry_id = $1 AND type = 'ASSIGN'`, [id])).length

  beforeAll(async () => {
    tdb = await createTestDb()
    ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    owner = await member('assign-a', 'OWNER')
    sales = await member('assign-a', 'SALES', owner.tenantId)
    other = await member('assign-a', 'ADMIN', owner.tenantId)
    outsider = await member('assign-b', 'OWNER')
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
      const [, inquiryId = '', action = ''] = /^\/api\/merchant\/inquiries\/([^/]+)\/?(.*)$/.exec(input) ?? []
      const context = { params: Promise.resolve({ inquiryId }) }
      const method = init?.method ?? 'GET'
      const request = {
        url: `${ORIGIN}${input}`,
        method,
        headers: new Headers({ origin: ORIGIN, 'content-type': 'application/json' }),
        body: new Response(String(init?.body ?? '')).body,
      } as unknown as Request
      if (method === 'GET' && action === '') return GET(request, context)
      if (method === 'GET' && action === 'collaboration') return readCollaboration(request, context)
      if (method === 'POST' && action === 'assign') return assign(request, context)
      throw new Error(`unexpected request ${method} ${input}`)
    })
  }, 120_000)

  afterEach(async () => {
    await act(async () => root?.unmount())
    root = null
    container?.remove()
  })

  afterAll(async () => {
    vi.unstubAllGlobals()
    await tdb?.close()
  })

  async function open(who: Session, inquiryId: string) {
    ctx.session = who
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => root?.render(h(MobileInquiryDetail, { inquiryId, locale: 'en' })))
    await vi.waitFor(async () => {
      await act(async () => {})
      expect(container.querySelector('[data-detail-state="loaded"]')).not.toBeNull()
    })
  }

  async function pressAssign() {
    await act(async () => container.querySelector<HTMLButtonElement>('[data-action="open-inquiry-more-sheet"]')?.click())
    const item = container.querySelector<HTMLButtonElement>('[data-action-sheet-item="assign"]')
    expect(item?.textContent).toContain('Assign to teammate')
    await act(async () => item?.click())
    // let any request the press started finish
    for (let i = 0; i < 20; i++) await act(async () => new Promise((resolve) => setTimeout(resolve, 10)))
  }

  const colleague = (name: string) => Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes(name))

  it('asks which colleague first and changes nothing until one is chosen', async () => {
    const id = await inquiry(sales.userId)
    await open(owner, id)
    await pressAssign()
    expect(await assignee(id), 'the inquiry must stay with its current assignee').toBe(sales.userId)
    expect(await assignEvents(id)).toBe(0)
    expect(colleague('assign-a ADMIN'), 'a colleague to choose').toBeDefined()
    expect(container.textContent).not.toContain('assign-b')
  })

  it('stores the chosen colleague, once for a double press', async () => {
    const id = await inquiry(sales.userId)
    await open(owner, id)
    await pressAssign()
    const choice = colleague('assign-a ADMIN')
    expect(choice, 'a colleague to choose').toBeDefined()
    await act(async () => {
      choice?.click()
      choice?.click()
    })
    await vi.waitFor(async () => {
      await act(async () => {})
      expect(await assignee(id)).toBe(other.userId)
    })
    expect(await assignEvents(id)).toBe(1)
    expect(container.textContent).not.toContain('Inquiry assigned to you')
  })

  it('refuses a sales member giving it to someone else, and a member of another workspace', async () => {
    const id = await inquiry(sales.userId)
    const give = (userId: string) => fetch(`/api/merchant/inquiries/${id}/assign`, { method: 'POST', body: JSON.stringify({ assigneeId: userId }) })
    ctx.session = sales
    expect((await give(other.userId)).status).toBe(403)
    ctx.session = owner
    expect((await give(outsider.userId)).status).toBe(404)
    ctx.session = outsider
    expect((await give(outsider.userId)).status).toBe(404)
    expect(await assignee(id)).toBe(sales.userId)
  })

  describe('keyboard focus after the actions dialog closes', () => {
    const find = (selector: string) => {
      const el = container.querySelector<HTMLElement>(selector)
      expect(el, selector).not.toBeNull()
      return el as HTMLElement
    }
    const actions = () => find('[data-mobile-actions-sheet]') as HTMLDialogElement
    const press = async (selector: string) => {
      const el = find(selector)
      await act(async () => {
        el.focus()
        el.click()
      })
    }
    // happy-dom has no Escape handling: this is what the browser does on Escape, with focus on a button in the dialog
    const escape = async () => {
      find('[data-action="assign-self"]').focus()
      await act(async () => {
        if (actions().dispatchEvent(new Event('cancel', { cancelable: true }))) actions().close()
      })
      expect(actions().open).toBe(false)
    }

    it('returns to the quick menu button when "Assign to teammate" opened it', async () => {
      await open(owner, await inquiry(sales.userId))
      find('[data-action="open-inquiry-more-sheet"]').focus()
      await pressAssign()
      expect(actions().open).toBe(true)
      await escape()
      expect((document.activeElement as HTMLElement).dataset.action).toBe('open-inquiry-more-sheet')

      // the same for the Close button
      await pressAssign()
      await press('[data-action="close-actions-sheet"]')
      expect(actions().open).toBe(false)
      expect((document.activeElement as HTMLElement).dataset.action).toBe('open-inquiry-more-sheet')
    })

    it('returns to the "more actions" button when that opened it, also after the quick menu was used', async () => {
      await open(owner, await inquiry(sales.userId))
      await pressAssign()
      await escape()
      await press('[data-action="open-actions-sheet"]')
      expect(actions().open).toBe(true)
      await escape()
      expect((document.activeElement as HTMLElement).dataset.action).toBe('open-actions-sheet')
    })

    it('stays in the next dialog when that opens before the close event arrives', async () => {
      await open(owner, await inquiry(sales.userId))
      await pressAssign()
      await escape()
      await press('[data-action="open-inquiry-more-sheet"]')
      const menu = find('[data-action-sheet]') as HTMLDialogElement
      expect(menu.open).toBe(true)
      expect(menu.contains(document.activeElement)).toBe(true)
      // browsers send "close" in a later task
      await act(async () => {
        actions().dispatchEvent(new Event('close'))
      })
      expect(menu.contains(document.activeElement), 'focus stays in the open menu').toBe(true)
    })
  })
})
