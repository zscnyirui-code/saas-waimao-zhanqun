// @vitest-environment happy-dom
// D2-03: new, in progress, quoted, negotiating, then won, lost or spam. The desktop inbox can record a lost inquiry, shows it as
// lost after a reload, and can reopen it. Real page, route handlers and database.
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
import { PATCH, GET as readInquiry } from '@/app/api/merchant/inquiries/[inquiryId]/route'
import { GET as listInquiries } from '@/app/api/merchant/inquiries/route'
import { SalesInquiriesDesktop } from '@/components/desktop/sales-inquiries'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const ORIGIN = 'https://admin.neutral-host.test'

describe('lost inquiries in the desktop inbox', () => {
  let tdb: TestDb
  let root: Root | null = null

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
    await sql(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')`, [tenant, user?.id, role])
    return { tenantId: tenant, userId: user?.id ?? '' }
  }

  /** A workspace whose inbox holds one inquiry in the given status. */
  async function inboxWith(status: string) {
    const slug = `lost-${randomUUID().slice(0, 8)}`
    const owner = await member(slug, 'OWNER')
    const id = randomUUID()
    await sql(`INSERT INTO inquiry (id, tenant_id, channel, buyer_name, message, assignee_id) VALUES ($1, $2, 'MANUAL', 'Elena', 'Need lamps', $3)`, [
      id,
      owner.tenantId,
      owner.userId,
    ])
    if (status !== 'NEW') await sql('UPDATE inquiry SET status = $2 WHERE id = $1', [id, status])
    return { slug, owner, id }
  }
  const stored = async (id: string) => (await sql<{ status: string }>('SELECT status FROM inquiry WHERE id = $1', [id]))[0]?.status
  const changes = async (id: string) =>
    (
      await sql<{ to: string }>(`SELECT payload->>'to' AS to FROM inquiry_event WHERE inquiry_id = $1 AND type = 'STATUS_CHANGE' ORDER BY created_at`, [id])
    ).map((r) => r.to)

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    tdb = await createTestDb()
    ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    // the page's requests go to the real route handlers
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
      const [, , , , inquiryId = '', action = ''] = input.split('/')
      const request = {
        url: `${ORIGIN}${input}`,
        method: init?.method ?? 'GET',
        headers: new Headers({ origin: ORIGIN, 'content-type': 'application/json' }),
        body: new Response(String(init?.body ?? '')).body,
      } as unknown as Request
      const context = { params: Promise.resolve({ inquiryId }) }
      if (!inquiryId) return listInquiries(request)
      if (action === 'assign') return assign(request, context)
      return init?.method === 'PATCH' ? PATCH(request, context) : readInquiry(request, context)
    })
  }, 120_000)

  const close = async () => {
    await act(async () => root?.unmount())
    root = null
    document.body.innerHTML = ''
  }
  afterEach(close)

  afterAll(async () => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  const settle = (check: () => void | Promise<void>) =>
    vi.waitFor(async () => {
      await act(async () => {})
      await check()
    })
  const shown = () => document.querySelector('[data-inquiry-current-status]')
  const action = (key: string) => document.querySelector<HTMLButtonElement>(`[data-inquiry-followup-action="status-${key}"]`)
  async function press(key: string) {
    expect(action(key), `button "${key}" on the inquiry drawer`).not.toBeNull()
    await act(async () => action(key)?.click())
  }

  /** Loads the inbox from the server and opens its inquiry. */
  async function open(who: Session, locale = 'en') {
    await close()
    ctx.session = who
    root = createRoot(document.body.appendChild(document.createElement('div')))
    await act(async () => root?.render(h(SalesInquiriesDesktop, { locale, escalationHref: '/inquiries/escalation', escalationLabel: 'E', liveEnabled: true })))
    await act(async () => document.querySelector<HTMLButtonElement>('[data-action="load-inquiry-inbox"]')?.click())
    await settle(() => expect(document.body.textContent).toContain('Elena'))
    await act(async () => document.querySelector<HTMLButtonElement>('[data-action="open-inquiry-studio"]')?.click())
    await settle(() => expect(shown()).not.toBeNull())
  }

  it('records a lost inquiry once and still shows it as lost after a reload', async () => {
    const { owner, id } = await inboxWith('QUOTED')
    await open(owner)
    await press('lost')
    await settle(async () => expect(await stored(id)).toBe('LOST'))
    await press('lost')
    await settle(() => expect(shown()?.textContent).toBe('Lost'))
    expect(await changes(id)).toEqual(['LOST'])

    await open(owner)
    expect(shown()?.getAttribute('data-inquiry-current-status')).toBe('lost')
    expect(shown()?.textContent).toBe('Lost')
    await open(owner, 'zh-CN')
    expect(shown()?.textContent).toMatch(/流失/)
  })

  it('reopens a lost inquiry when the buyer comes back', async () => {
    const { owner, id } = await inboxWith('LOST')
    await open(owner)
    await press('processing')
    await settle(async () => expect(await stored(id)).toBe('IN_PROGRESS'))
    expect(shown()?.getAttribute('data-inquiry-current-status')).toBe('processing')
  })

  it('does not say "in progress" when the stored status stays quoted', async () => {
    const { owner, id } = await inboxWith('QUOTED')
    await open(owner)
    await press('processing')
    await settle(() => expect(document.querySelector('[data-inquiry-followup-receipt],[data-inquiry-followup-error]')).not.toBeNull())
    expect(await stored(id)).toBe('QUOTED')
    expect(shown()?.getAttribute('data-inquiry-current-status')).toBe('quoted')
  })

  it('refuses a read-only member and another workspace', async () => {
    const { slug, owner, id } = await inboxWith('IN_PROGRESS')
    const viewer = await member(slug, 'VIEWER', owner.tenantId)
    const outsider = await member(`${slug}-b`, 'OWNER')
    const attempt = async (who: Session) => {
      ctx.session = who
      return (await fetch(`/api/merchant/inquiries/${id}`, { method: 'PATCH', body: JSON.stringify({ status: 'LOST' }) })).status
    }
    expect(await attempt(viewer)).toBe(403)
    expect(await attempt(outsider)).toBe(404)
    expect(await stored(id)).toBe('IN_PROGRESS')
  })
})
