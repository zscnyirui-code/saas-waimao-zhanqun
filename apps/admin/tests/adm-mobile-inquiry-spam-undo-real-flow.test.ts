// @vitest-environment happy-dom
// D2-09 / D2-03 on the phone: an inquiry marked as spam by mistake can be put back from the same page.
// The page's requests go through the real route handlers against the migrated database.
import { randomUUID } from 'node:crypto'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import { acceptPublicInquiryInDb } from '../../../packages/db-repositories/src/public-inquiry-intake.ts'

type Session = { tenantId: string; userId: string }

const ctx = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session, requireSession: async () => ctx.session }))

import { GET, PATCH } from '@/app/api/merchant/inquiries/[inquiryId]/route'
import { POST as markSpam } from '@/app/api/merchant/inquiries/[inquiryId]/spam/route'
import { POST as undoSpam } from '@/app/api/merchant/inquiries/[inquiryId]/spam/undo/route'
import { MobileInquiryDetail } from '@/components/mobile/mobile-inquiry-detail'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const ORIGIN = 'https://admin.neutral-host.test'
const UNDO = /undo|not spam|restore/i

describe('mobile inquiry detail: undo "mark as spam"', () => {
  let tdb: TestDb
  let edge: ReturnType<typeof createEntryDb>
  let owner: Session
  let viewer: Session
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

  async function inquiry(status: string): Promise<string> {
    const id = randomUUID()
    await sql(
      `INSERT INTO inquiry (id, tenant_id, channel, buyer_name, buyer_email, message, status)
       VALUES ($1, $2, 'MANUAL', 'Elena', $3, 'Need 500 LED panels', $4)`,
      [id, owner.tenantId, `buyer-${id.slice(0, 8)}@lumen-trade.example`, status],
    )
    return id
  }

  const storedStatus = async (id: string) => (await sql<{ status: string }>('SELECT status FROM inquiry WHERE id = $1', [id]))[0]?.status
  const restores = async (id: string) =>
    (
      await sql<{ id: string }>(
        `SELECT id FROM inquiry_event WHERE inquiry_id = $1 AND type = 'STATUS_CHANGE' AND payload->>'from' = 'SPAM' AND payload->>'to' = 'NEW'`,
        [id],
      )
    ).length

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://unused.invalid/test')
    tdb = await createTestDb()
    edge = createEntryDb(tdb.appDriver, 'edge')
    ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    owner = await member('undo-a', 'OWNER')
    viewer = await member('undo-a', 'VIEWER', owner.tenantId)
    outsider = await member('undo-b', 'OWNER')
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
      if (method === 'PATCH' && action === '') return PATCH(request, context)
      if (method === 'POST' && action === 'spam') return markSpam(request, context)
      if (method === 'POST' && action === 'spam/undo') return undoSpam(request, context)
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
    vi.unstubAllEnvs()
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

  const badge = () => container.querySelector('header')?.textContent ?? ''
  const undoButton = () => Array.from(container.querySelectorAll('button')).find((b) => UNDO.test(b.textContent ?? ''))

  async function markAsSpam() {
    await act(async () => container.querySelector<HTMLButtonElement>('[data-action="open-inquiry-more-sheet"]')?.click())
    await act(async () => container.querySelector<HTMLButtonElement>('[data-action-sheet-item="mark-spam"]')?.click())
    await vi.waitFor(async () => {
      await act(async () => {})
      expect(badge()).toContain('Spam')
    })
  }

  const post = (path: string) => fetch(path, { method: 'POST', body: '{}' })

  it('offers an undo right after marking, puts the inquiry back to New, and stores it once for a double press', async () => {
    const id = await inquiry('NEW')
    await open(owner, id)
    expect(undoButton(), 'nothing to undo before marking').toBeUndefined()
    await markAsSpam()
    expect(await storedStatus(id)).toBe('SPAM')

    const undo = undoButton()
    expect(undo, 'an undo button after marking as spam').toBeDefined()
    await act(async () => {
      undo?.click()
      undo?.click()
    })
    await vi.waitFor(async () => {
      await act(async () => {})
      expect(badge()).toContain('New')
    })
    expect(await storedStatus(id)).toBe('NEW')
    expect(await restores(id)).toBe(1)
    expect(container.textContent).not.toContain('Marked as spam and saved.')
    expect(container.querySelector('[role="alert"]')).toBeNull()
    expect(undoButton()).toBeUndefined()
  })

  it('still offers the undo when a spam inquiry is opened later', async () => {
    const id = await inquiry('SPAM')
    await open(owner, id)
    expect(badge()).toContain('Spam')
    const undo = undoButton()
    expect(undo, 'an undo button on an inquiry stored as spam').toBeDefined()
    await act(async () => undo?.click())
    await vi.waitFor(async () => {
      await act(async () => {})
      expect(badge()).toContain('New')
    })
    expect(await storedStatus(id)).toBe('NEW')
  })

  it('shows an error, not a success, when the inquiry was already put back elsewhere', async () => {
    const id = await inquiry('NEW')
    await open(owner, id)
    await markAsSpam()
    expect((await post(`/api/merchant/inquiries/${id}/spam/undo`)).status).toBe(200)

    const undo = undoButton()
    expect(undo, 'an undo button after marking as spam').toBeDefined()
    await act(async () => undo?.click())
    await vi.waitFor(async () => {
      await act(async () => {})
      expect(container.querySelector('[role="alert"]')).not.toBeNull()
    })
    expect(await restores(id)).toBe(1)
  })

  it('does not let a viewer or another workspace put it back', async () => {
    const id = await inquiry('SPAM')
    ctx.session = outsider
    expect((await post(`/api/merchant/inquiries/${id}/spam/undo`)).status).toBe(404)
    ctx.session = viewer
    expect((await post(`/api/merchant/inquiries/${id}/spam/undo`)).status).toBe(403)

    await open(viewer, id)
    expect(undoButton(), 'a read-only member gets no undo button').toBeUndefined()
    expect(await storedStatus(id)).toBe('SPAM')
    expect(await restores(id)).toBe(0)
  })

  describe('when the sender was blocked from an earlier inquiry', () => {
    /** What the buyer form on the published site does; returns the stored row. */
    async function arrives(who: Session, email: string) {
      const message = `message ${randomUUID()}`
      await acceptPublicInquiryInDb(edge, { tenantId: who.tenantId }, { idempotencyKey: randomUUID(), buyerEmail: email, message, consent: {} })
      const [row] = await sql<{ id: string; status: string }>('SELECT id, status FROM inquiry WHERE tenant_id = $1 AND message = $2', [who.tenantId, message])
      return row as { id: string; status: string }
    }

    /** A first inquiry from this address, marked as spam with the given block. */
    async function blockedBy(who: Session, email: string, mode: 'BLOCK_SENDER_EMAIL' | 'BLOCK_SENDER_DOMAIN') {
      const { id } = await arrives(who, email)
      await block(who, id, mode)
      return id
    }

    async function block(who: Session, id: string, mode: 'BLOCK_SENDER_EMAIL' | 'BLOCK_SENDER_DOMAIN') {
      ctx.session = who
      const body = JSON.stringify({ mode, reasonCode: 'UNSOLICITED_SEO_AD', blockTarget: null })
      expect((await fetch(`/api/merchant/inquiries/${id}/spam`, { method: 'POST', body })).status).toBe(200)
    }

    async function undoOnPage(id: string) {
      await open(owner, id)
      await act(async () => undoButton()?.click())
      await vi.waitFor(async () => {
        await act(async () => {})
        expect(badge()).toContain('New')
      })
      expect(await storedStatus(id)).toBe('NEW')
    }

    it('lets the next inquiry from that sender in, and a replayed undo does not lift a later block', async () => {
      const email = 'elena@undo-one.example'
      const first = await blockedBy(owner, email, 'BLOCK_SENDER_EMAIL')
      const held = await arrives(owner, 'Elena@Undo-One.example')
      expect(held.status).toBe('SPAM')

      await undoOnPage(held.id)
      const next = await arrives(owner, email)
      expect(next.status, 'the next inquiry from a sender marked "not spam"').toBe('NEW')
      expect(await storedStatus(first), 'the first inquiry keeps its own mark').toBe('SPAM')

      await block(owner, next.id, 'BLOCK_SENDER_EMAIL')
      expect((await post(`/api/merchant/inquiries/${held.id}/spam/undo`)).status).toBe(409)
      expect(await restores(held.id)).toBe(1)
      expect((await arrives(owner, email)).status).toBe('SPAM')
    })

    it('keeps blocks of other senders and of other workspaces', async () => {
      const email = 'elena@undo-two.example'
      await blockedBy(owner, email, 'BLOCK_SENDER_EMAIL')
      await blockedBy(owner, 'other@undo-two.example', 'BLOCK_SENDER_EMAIL')
      await blockedBy(owner, 'x@undo-elsewhere.example', 'BLOCK_SENDER_DOMAIN')
      await blockedBy(outsider, email, 'BLOCK_SENDER_EMAIL')
      await blockedBy(outsider, 'x@undo-two.example', 'BLOCK_SENDER_DOMAIN')
      const held = await arrives(owner, email)

      await undoOnPage(held.id)
      expect((await arrives(owner, email)).status).toBe('NEW')
      expect((await arrives(owner, 'other@undo-two.example')).status, 'another sender').toBe('SPAM')
      expect((await arrives(owner, 'y@undo-elsewhere.example')).status, 'another domain').toBe('SPAM')
      expect((await arrives(outsider, email)).status, 'the same sender in another workspace').toBe('SPAM')
      expect((await arrives(outsider, 'y@undo-two.example')).status, 'the same domain in another workspace').toBe('SPAM')
    })

    it('lifts a block of the whole domain, as releasing from quarantine does', async () => {
      await blockedBy(owner, 'elena@undo-three.example', 'BLOCK_SENDER_DOMAIN')
      const held = await arrives(owner, 'marta@undo-three.example')
      expect(held.status).toBe('SPAM')

      await undoOnPage(held.id)
      expect((await arrives(owner, 'marta@undo-three.example')).status).toBe('NEW')
    })

    it('leaves the block in place when a viewer or another workspace is refused', async () => {
      const email = 'elena@undo-four.example'
      await blockedBy(owner, email, 'BLOCK_SENDER_EMAIL')
      const held = await arrives(owner, email)
      ctx.session = outsider
      expect((await post(`/api/merchant/inquiries/${held.id}/spam/undo`)).status).toBe(404)
      ctx.session = viewer
      expect((await post(`/api/merchant/inquiries/${held.id}/spam/undo`)).status).toBe(403)
      expect(await storedStatus(held.id)).toBe('SPAM')
      expect((await arrives(owner, email)).status).toBe('SPAM')
    })
  })
})
