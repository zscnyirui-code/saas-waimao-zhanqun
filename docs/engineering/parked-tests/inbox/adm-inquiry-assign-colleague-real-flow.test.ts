// @vitest-environment happy-dom
// D2-04 manual assignment: an owner or admin hands an inquiry to a colleague from the inquiry page. Real panel, route handlers
// and database. The page contract: select[name="assignee"] (option value = user id, current assignee selected) and a button
// [data-action="assign-colleague"].
import { randomUUID } from 'node:crypto'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

type Session = { tenantId: string; userId: string }

const ctx = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session, requireSession: async () => ctx.session }))

import { POST as assign } from '@/app/api/merchant/inquiries/[inquiryId]/assign/route'
import { GET as readPanel, POST as writePanel } from '@/app/api/merchant/inquiries/[inquiryId]/collaboration/route'
import { InquiryCollaboration } from '@/components/inquiry-collaboration/panel'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const ORIGIN = 'https://admin.neutral-host.test'
const SELECT = 'select[name="assignee"]'
const SAVE = '[data-action="assign-colleague"]'

describe('assigning an inquiry to a colleague', () => {
  let tdb: TestDb
  let owner: Session
  let admin: Session
  let sales: Session
  let otherSales: Session
  let viewer: Session
  let editor: Session
  let outsider: Session
  let inquiryId = ''
  let root: Root | null = null

  const sql = <T extends Record<string, unknown>>(text: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(text, params)).rows
    })

  async function member(name: string, role: string, tenantId: string): Promise<Session> {
    const [user] = await sql<{ id: string }>('INSERT INTO user_account (email, display_name) VALUES ($1, $2) RETURNING id', [`${name}@assign.test`, name])
    await sql(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')`, [tenantId, user?.id, role])
    return { tenantId, userId: user?.id ?? '' }
  }
  async function workspace(slug: string): Promise<string> {
    const [tenant] = await sql<{ id: string }>(
      `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, $1, $1, 'US', 'lighting', '1.0', 'ACTIVE') RETURNING id`,
      [slug],
    )
    return tenant?.id ?? ''
  }

  const stored = async () =>
    (await sql<{ assignee_id: string | null; status: string }>('SELECT assignee_id, status FROM inquiry WHERE id = $1', [inquiryId]))[0]
  const assignEvents = async () => (await sql(`SELECT 1 FROM inquiry_event WHERE inquiry_id = $1 AND type = 'ASSIGN'`, [inquiryId])).length

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    tdb = await createTestDb()
    ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    const a = await workspace('assign-a')
    owner = await member('olga', 'OWNER', a)
    admin = await member('adam', 'ADMIN', a)
    sales = await member('sam', 'SALES', a)
    otherSales = await member('sue', 'SALES', a)
    viewer = await member('vera', 'VIEWER', a)
    editor = await member('ed', 'EDITOR', a)
    outsider = await member('otto', 'OWNER', await workspace('assign-b'))
    // the panel's requests go to the real route handlers
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
      const [, , , , id = '', action = ''] = input.split('/')
      const request = {
        url: `${ORIGIN}${input}`,
        method: init?.method ?? 'GET',
        headers: new Headers({ origin: ORIGIN, 'content-type': 'application/json' }),
        body: new Response(String(init?.body ?? '')).body,
      } as unknown as Request
      const context = { params: Promise.resolve({ inquiryId: id }) }
      if (action === 'assign') return assign(request, context)
      return init?.method === 'POST' ? writePanel(request, context) : readPanel(request, context)
    })
  }, 120_000)

  beforeEach(async () => {
    inquiryId = randomUUID()
    await sql(`INSERT INTO inquiry (id, tenant_id, channel, buyer_name, message) VALUES ($1, $2, 'MANUAL', 'Elena', 'Need lamps')`, [inquiryId, owner.tenantId])
  })

  const close = async () => {
    await act(async () => root?.unmount())
    root = null
    document.body.innerHTML = ''
  }
  afterEach(async () => {
    await sql('UPDATE tenant SET sales_sees_own_inquiries_only = false WHERE id = $1', [owner.tenantId])
    await close()
  })

  afterAll(async () => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  async function open(who: Session) {
    await close()
    ctx.session = who
    root = createRoot(document.body.appendChild(document.createElement('div')))
    await act(async () => root?.render(h(InquiryCollaboration, { inquiryId, locale: 'en' })))
    await vi.waitFor(async () => {
      await act(async () => {})
      expect(document.querySelector('[data-inquiry-collab="ready"] textarea, [data-inquiry-collab="ready"] h3')).not.toBeNull()
    })
  }
  const picker = () => document.querySelector<HTMLSelectElement>(SELECT)
  async function pick(who: Session) {
    const select = picker()
    expect(select, 'the inquiry page offers a colleague to assign to').not.toBeNull()
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set?.call(select, who.userId)
      select?.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(select?.value).toBe(who.userId)
  }
  const save = () => act(async () => document.querySelector<HTMLButtonElement>(SAVE)?.click())

  it('stores the chosen colleague, once, and shows them after a reload', async () => {
    await open(owner)
    await pick(sales)
    await save()
    await vi.waitFor(async () => {
      await act(async () => {})
      expect(await stored()).toEqual({ assignee_id: sales.userId, status: 'IN_PROGRESS' })
    })
    await act(async () => {})
    await save()
    expect(await assignEvents()).toBe(1)

    await open(admin)
    expect(picker()?.value).toBe(sales.userId)
  })

  it('offers only colleagues of this workspace who can work on inquiries', async () => {
    await open(owner)
    const offered = [...(picker()?.options ?? [])].map((o) => o.value).filter(Boolean)
    expect(offered).toEqual(expect.arrayContaining([owner.userId, admin.userId, sales.userId, otherSales.userId]))
    for (const who of [viewer, editor, outsider]) expect(offered).not.toContain(who.userId)
  })

  it('can hand the inquiry to a sales member who sees only their own inquiries', async () => {
    await sql('UPDATE tenant SET sales_sees_own_inquiries_only = true WHERE id = $1', [owner.tenantId])
    ctx.session = sales
    expect((await fetch(`/api/merchant/inquiries/${inquiryId}/collaboration`)).status).toBe(404)
    await open(owner)
    await pick(sales)
    await save()
    await vi.waitFor(async () => {
      await act(async () => {})
      expect((await stored())?.assignee_id).toBe(sales.userId)
    })
    ctx.session = sales
    expect((await fetch(`/api/merchant/inquiries/${inquiryId}/collaboration`)).status).toBe(200)
    ctx.session = otherSales
    expect((await fetch(`/api/merchant/inquiries/${inquiryId}/collaboration`)).status).toBe(404)
  })

  it('offers no picker to roles that may not assign others, and the server refuses them and other workspaces', async () => {
    for (const who of [sales, viewer]) {
      await open(who)
      expect(picker()).toBeNull()
    }
    const attempt = async (who: Session, assigneeId: string) => {
      ctx.session = who
      return (await fetch(`/api/merchant/inquiries/${inquiryId}/assign`, { method: 'POST', body: JSON.stringify({ assigneeId }) })).status
    }
    expect(await attempt(sales, otherSales.userId)).toBe(403)
    expect(await attempt(viewer, sales.userId)).toBe(403)
    expect(await attempt(outsider, outsider.userId)).toBe(404)
    expect(await attempt(owner, outsider.userId)).toBe(404)
    expect(await stored()).toEqual({ assignee_id: null, status: 'NEW' })
  })
})
