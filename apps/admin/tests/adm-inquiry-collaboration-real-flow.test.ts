// D2-06: notes, mentions and tags on an inquiry. Real route handlers, migrations, RLS and the `admin` database entry.
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import { acceptPublicInquiryInDb } from '../../../packages/db-repositories/src/public-inquiry-intake.ts'

type Session = { tenantId: string; userId: string }

const ctx = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session, requireSession: async () => ctx.session }))

import { GET, POST } from '@/app/api/merchant/inquiries/[inquiryId]/collaboration/route'
import { GET as notifications } from '@/app/api/notifications/route'
import type { CollaborationView } from '@/server/inquiry-collaboration'

const ORIGIN = 'https://admin.neutral-host.test'

describe('inquiry collaboration', () => {
  let tdb: TestDb
  let owner: Session
  let sales: Session
  let viewer: Session
  let outsider: Session
  let inquiryId = ''

  const sql = <T extends Record<string, unknown>>(text: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(text, params)).rows
    })

  async function member(tenantId: string, email: string, role: string): Promise<Session> {
    const [user] = await sql<{ id: string }>('INSERT INTO user_account (email, display_name) VALUES ($1, $2) RETURNING id', [email, email.split('@')[0]])
    await sql(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')`, [tenantId, user?.id, role])
    return { tenantId, userId: user?.id ?? '' }
  }
  async function workspace(slug: string): Promise<Session> {
    const [tenant] = await sql<{ id: string }>(
      `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, $1, $1, 'US', 'lighting', '1.0', 'ACTIVE') RETURNING id`,
      [slug],
    )
    return member(tenant?.id ?? '', `owner@${slug}.test`, 'OWNER')
  }

  const at = () => ({ params: Promise.resolve({ inquiryId }) })
  async function read(who: Session) {
    ctx.session = who
    const res = await GET(new Request(`${ORIGIN}/api`), at())
    return { status: res.status, view: (await res.json()) as CollaborationView }
  }
  async function write(who: Session, body: unknown) {
    ctx.session = who
    const request = new Request(`${ORIGIN}/api/merchant/inquiries/${inquiryId}/collaboration`, {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    return (await POST(request, at())).status
  }
  const inbox = async (who: Session) => {
    ctx.session = who
    return ((await (await notifications()).json()) as { items: { eventType: string | null }[] }).items.map((i) => i.eventType)
  }

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    tdb = await createTestDb()
    const edge = createEntryDb(tdb.appDriver, 'edge')
    ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    owner = await workspace('collab-a')
    outsider = await workspace('collab-b')
    sales = await member(owner.tenantId, 'sam@collab-a.test', 'SALES')
    viewer = await member(owner.tenantId, 'vera@collab-a.test', 'VIEWER')
    await acceptPublicInquiryInDb(
      edge,
      { tenantId: owner.tenantId },
      { idempotencyKey: randomUUID(), buyerEmail: 'b@buyer.example', message: 'hi', consent: {} },
    )
    inquiryId = (await sql<{ id: string }>('SELECT id FROM inquiry WHERE tenant_id = $1', [owner.tenantId]))[0]?.id ?? ''
  }, 120_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  it('saves a note with a mention, and only the mentioned colleague is notified', async () => {
    // The new inquiry itself already alerted the owner and sales; the note may only add one alert, for sam.
    expect(await inbox(sales)).toEqual(['inquiry.received'])
    const ownerBefore = await inbox(owner)
    const viewerBefore = await inbox(viewer)
    expect([...ownerBefore, ...viewerBefore]).not.toContain('inquiry.mentioned')

    expect((await read(owner)).view.colleagues.map((c) => c.name)).toEqual(['sam', 'vera'])
    expect(await write(owner, { action: 'note', body: 'Please quote 500 pcs', mentions: [sales.userId] })).toBe(200)

    const { view } = await read(sales)
    expect(view.notes).toMatchObject([{ body: 'Please quote 500 pcs', author: 'owner', mentions: ['sam'] }])
    expect(await inbox(sales)).toEqual(['inquiry.mentioned', 'inquiry.received'])
    expect(await inbox(viewer)).toEqual(viewerBefore)
    expect(await inbox(owner)).toEqual(ownerBefore)
  })

  it('adds and removes tags that survive a reload', async () => {
    expect(await write(sales, { action: 'add-tag', tag: 'VIP' })).toBe(200)
    expect(await write(owner, { action: 'add-tag', tag: '样品' })).toBe(200)
    expect(await write(owner, { action: 'add-tag', tag: 'VIP' })).toBe(200)
    expect((await read(owner)).view.tags).toEqual(['VIP', '样品'])
    expect(await write(owner, { action: 'remove-tag', tag: 'VIP' })).toBe(200)
    expect((await read(sales)).view.tags).toEqual(['样品'])
    expect(await sql('SELECT tags FROM inquiry WHERE id = $1', [inquiryId])).toEqual([{ tags: ['样品'] }])
  })

  it('lets a viewer read but not write, and hides the inquiry from another workspace', async () => {
    expect((await read(viewer)).view).toMatchObject({ canWrite: false, colleagues: [], tags: ['样品'] })
    expect(await write(viewer, { action: 'add-tag', tag: 'no' })).toBe(403)
    expect(await write(viewer, { action: 'note', body: 'no', mentions: [] })).toBe(403)
    expect((await read(outsider)).status).toBe(404)
    expect(await write(outsider, { action: 'add-tag', tag: 'no' })).toBe(404)
    expect(await write(owner, { action: 'note', body: 'x', mentions: [outsider.userId] })).toBe(400)
    expect((await read(owner)).view.notes).toHaveLength(1)
  })

  it('keeps a restricted sales member out of inquiries that are not theirs', async () => {
    await sql('UPDATE tenant SET sales_sees_own_inquiries_only = true WHERE id = $1', [owner.tenantId])
    expect((await read(sales)).status).toBe(404)
    expect((await read(owner)).view.colleagues.map((c) => c.name)).toEqual(['vera'])
    expect(await write(owner, { action: 'note', body: 'x', mentions: [sales.userId] })).toBe(400)
  })
})
