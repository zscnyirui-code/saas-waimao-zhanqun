// D1 手工录入询盘与同事转交。真实路由、迁移、RLS 与 `admin` 数据库入口。
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

type Session = { tenantId: string; userId: string }

const ctx = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session, requireSession: async () => ctx.session }))

import { POST as assign } from '@/app/api/merchant/inquiries/[inquiryId]/assign/route'
import { GET, POST } from '@/app/api/merchant/inquiries/route'
import { GET as rules } from '@/app/api/merchant/inquiry-rules/route'

const ORIGIN = 'https://admin.neutral-host.test'

describe('manual inquiry entry and colleague transfer', () => {
  let tdb: TestDb
  let owner: Session
  let sales: Session
  let viewer: Session
  let outsider: Session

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

  const send = (path: string, body: unknown) =>
    new Request(`${ORIGIN}${path}`, { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify(body) })
  async function add(who: Session, body: Record<string, unknown>) {
    ctx.session = who
    const res = await POST(send('/api/merchant/inquiries', body))
    return { status: res.status, body: (await res.json()) as { id?: string } }
  }
  async function listed(who: Session) {
    ctx.session = who
    const res = await GET(new Request(`${ORIGIN}/api/merchant/inquiries`))
    return ((await res.json()) as { items: { id: string }[] }).items.map((i) => i.id)
  }
  async function transfer(who: Session, inquiryId: string, assigneeId: string) {
    ctx.session = who
    const res = await assign(send(`/api/merchant/inquiries/${inquiryId}/assign`, { assigneeId }), { params: Promise.resolve({ inquiryId }) })
    return res.status
  }
  const assignee = async (id: string) => (await sql<{ assignee_id: string | null }>('SELECT assignee_id FROM inquiry WHERE id = $1', [id]))[0]?.assignee_id

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    tdb = await createTestDb()
    ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    owner = await workspace('manual-a')
    outsider = await workspace('manual-b')
    sales = await member(owner.tenantId, 'sam@manual-a.test', 'SALES')
    viewer = await member(owner.tenantId, 'vera@manual-a.test', 'VIEWER')
  }, 240_000)
  afterAll(async () => {
    await tdb?.close()
  })

  it('stores one row for a repeated submit, lists it, alerts the others and sends nothing to the buyer', async () => {
    const entry = { idempotencyKey: randomUUID(), buyerName: 'Karl Card', buyerEmail: 'Karl@Card.example', buyerCountry: 'de', message: 'Asked for 50 pumps' }
    const [first, second] = [await add(owner, entry), await add(owner, entry)]
    expect([first.status, second.status]).toEqual([201, 200])
    const id = first.body.id ?? ''
    expect(second.body.id).toBe(id)
    const rows = await sql('SELECT tenant_id, channel, buyer_email, buyer_country, status, contact_id IS NOT NULL AS linked FROM inquiry')
    expect(rows).toEqual([{ tenant_id: owner.tenantId, channel: 'MANUAL', buyer_email: 'karl@card.example', buyer_country: 'DE', status: 'NEW', linked: true }])
    expect(await listed(owner)).toContain(id)
    expect(await listed(outsider)).toEqual([])
    const alerts = await sql<{ user_id: string }>(`SELECT user_id FROM notification WHERE event_type = 'inquiry.received'`)
    expect(alerts.map((a) => a.user_id)).toEqual([sales.userId])
    expect(await sql('SELECT 1 FROM outbound_message')).toEqual([])
    expect(await sql('SELECT 1 FROM notification_delivery')).toEqual([])
  })

  it('applies the assignment rules', async () => {
    await sql(`INSERT INTO inquiry_setting (tenant_id, assignment_mode) VALUES ($1, 'ROUND_ROBIN')`, [owner.tenantId])
    await sql(
      `INSERT INTO inquiry_assignment_rule (tenant_id, position, membership_id, enabled)
       SELECT tenant_id, 1, id, true FROM membership WHERE tenant_id = $1 AND user_id = $2`,
      [owner.tenantId, sales.userId],
    )
    const { status, body } = await add(owner, { idempotencyKey: randomUUID(), buyerName: 'Phone caller', message: 'Call back' })
    expect(status).toBe(201)
    expect(await assignee(body.id ?? '')).toBe(sales.userId)
  })

  it('applies region rules to a manual entry as it does to a website inquiry', async () => {
    await sql(`UPDATE inquiry_setting SET assignment_mode = 'RULES' WHERE tenant_id = $1`, [owner.tenantId])
    await sql(`UPDATE inquiry_assignment_rule SET match_country = 'EU' WHERE tenant_id = $1`, [owner.tenantId])
    const german = await add(owner, { idempotencyKey: randomUUID(), buyerName: 'Greta', buyerCountry: 'DE', message: 'fair' })
    const american = await add(owner, { idempotencyKey: randomUUID(), buyerName: 'Amy', buyerCountry: 'US', message: 'fair' })
    expect(await assignee(german.body.id ?? '')).toBe(sales.userId)
    expect(await assignee(american.body.id ?? '')).toBeNull()
  })

  it('refuses a viewer and a missing name', async () => {
    expect((await add(viewer, { idempotencyKey: randomUUID(), buyerName: 'x', message: 'y' })).status).toBe(403)
    expect((await add(owner, { idempotencyKey: randomUUID(), message: 'y' })).status).toBe(400)
  })

  it('lets the owner hand an inquiry to a colleague; SALES cannot, the other tenant gets 404', async () => {
    const id = (await add(owner, { idempotencyKey: randomUUID(), buyerName: 'Transfer', message: 'z' })).body.id ?? ''
    ctx.session = owner
    const list = (await (await rules(new Request(`${ORIGIN}/api/merchant/inquiry-rules`))).json()) as { role: string; members: { userId: string }[] }
    expect(list.members.map((m) => m.userId)).toContain(sales.userId)
    expect(await transfer(sales, id, owner.userId)).toBe(403)
    expect(await transfer(outsider, id, outsider.userId)).toBe(404)
    for (const role of ['EDITOR', 'FINANCE']) {
      const cannotAnswer = await member(owner.tenantId, `${role.toLowerCase()}@manual-a.test`, role)
      expect(await transfer(owner, id, cannotAnswer.userId)).toBe(404)
    }
    expect(await transfer(owner, id, viewer.userId)).toBe(404)
    expect(await transfer(owner, id, sales.userId)).toBe(200)
    expect(await assignee(id)).toBe(sales.userId)
  })
})
