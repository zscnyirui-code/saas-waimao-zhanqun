// @vitest-environment happy-dom
// #36: the mobile inquiry page's "Mark as spam" saves through the real PATCH route against the migrated database.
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

import { GET, PATCH } from '@/app/api/merchant/inquiries/[inquiryId]/route'
import { MobileInquiryDetail } from '@/components/mobile/mobile-inquiry-detail'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

describe('mobile inquiry detail: mark as spam', () => {
  let tdb: TestDb
  let owner: Session
  let viewer: Session
  let outsider: Session
  let inquiryId: string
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

  const storedStatus = async () => (await sql<{ status: string }>('SELECT status FROM inquiry WHERE id = $1', [inquiryId]))[0]?.status

  beforeAll(async () => {
    tdb = await createTestDb()
    const db = createEntryDb(tdb.appDriver, 'admin')
    ctx.getDb.mockResolvedValue(db)
    owner = await member('spam-a', 'OWNER')
    viewer = await member('spam-a', 'VIEWER', owner.tenantId)
    outsider = await member('spam-b', 'OWNER')
    inquiryId = randomUUID()
    await sql(
      `INSERT INTO inquiry (id, tenant_id, channel, buyer_name, buyer_email, message, status)
       VALUES ($1, $2, 'MANUAL', 'Elena', 'elena@lumen-trade.example', 'Need 500 LED panels', 'NEW')`,
      [inquiryId, owner.tenantId],
    )
    // the page's requests go to the real route handlers
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
      const context = { params: Promise.resolve({ inquiryId: input.split('/').pop() ?? '' }) }
      const origin = 'https://admin.neutral-host.test'
      const request = {
        url: `${origin}${input}`,
        method: init?.method ?? 'GET',
        headers: new Headers({ origin, 'content-type': 'application/json' }),
        body: new Response(String(init?.body ?? '')).body,
      } as unknown as Request
      return init?.method === 'PATCH' ? PATCH(request, context) : GET(request, context)
    })
  }, 120_000)

  afterEach(async () => {
    await act(async () => root?.unmount())
    container?.remove()
  })

  afterAll(async () => {
    vi.unstubAllGlobals()
    await tdb?.close()
  })

  async function open(who: Session) {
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

  async function pressMarkSpam(role: 'status' | 'alert'): Promise<string> {
    await act(async () => container.querySelector<HTMLButtonElement>('[data-action="open-inquiry-more-sheet"]')?.click())
    await act(async () => container.querySelector<HTMLButtonElement>('[data-action-sheet-item="mark-spam"]')?.click())
    return vi.waitFor(async () => {
      await act(async () => {})
      const banner = container.querySelector(`[role="${role}"]`)
      expect(banner).not.toBeNull()
      return banner?.textContent ?? ''
    })
  }

  it('refuses a role without reply permission and leaves the status alone', async () => {
    await open(viewer)
    expect(await pressMarkSpam('alert')).toContain('do not have permission')
    expect(await storedStatus()).toBe('NEW')
  })

  it("refuses another workspace's member", async () => {
    ctx.session = outsider
    const res = await fetch(`/api/merchant/inquiries/${inquiryId}`, { method: 'PATCH', body: JSON.stringify({ status: 'SPAM' }) })
    expect(res.status).toBe(404)
    expect(await storedStatus()).toBe('NEW')
  })

  it('stores SPAM, says so, and still shows it after a reload', async () => {
    await open(owner)
    expect(await pressMarkSpam('status')).toBe('Marked as spam and saved.')
    expect(await storedStatus()).toBe('SPAM')

    await act(async () => root?.unmount())
    container.remove()
    await open(owner)
    expect(container.querySelector('header')?.textContent).toContain('Spam')
  })
})
