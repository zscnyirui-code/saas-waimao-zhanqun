// H2-06: the members who may decide a quote request are told, the author hears the decision, a waiting request is
// reminded once before it expires and closes by default. Real handlers, migrations and `admin` entry.
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const who = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: who.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => who.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))

import { POST as send } from '@/app/api/merchant/quotes/[quoteId]/send/route'
import { POST as submit } from '@/app/api/merchant/quotes/[quoteId]/submit-approval/route'
import { POST as createQuote } from '@/app/api/merchant/quotes/route'
import { POST as decide } from '@/app/api/merchant/workflows/approvals/[approvalId]/route'
import { GET as inbox } from '@/app/api/notifications/route'
import copy from '@/components/ui/notification-drawer-messages.en.json'
import { parseNotificationsPayload, toNotificationViewItems } from '@/components/ui/notification-drawer-model'
import { sweepNotifications } from '@/server/notification-sweep'

const ORIGIN = 'https://admin.neutral-host.test'
type Member = { tenantId: string; userId: string }
let testDb: TestDb
let owner: Member
let admin: Member
let sales: Member
let finance: Member
let other: Member

const provision = (email: string, slug: string) =>
  testDb.db.asAuth({}, async (tx) => {
    const res = await tx.query<{ out_tenant_id: string; out_user_id: string }>('SELECT * FROM a1_self_service_provision_workspace($1, $2, $3, $4, $5, NULL)', [
      email,
      slug,
      slug,
      'lighting',
      'en',
    ])
    const row = res.rows[0] as { out_tenant_id: string; out_user_id: string }
    return { tenantId: row.out_tenant_id, userId: row.out_user_id }
  })
const platform = <T>(work: (tx: Parameters<Parameters<TestDb['db']['asPlatform']>[1]>[0]) => Promise<T>) =>
  testDb.db.asPlatform({ staffId: randomUUID(), reason: 'test' }, work)
async function member(tenantId: string, role: string, name = role.toLowerCase()): Promise<Member> {
  const userId = randomUUID()
  await platform(async (tx) => {
    await tx.query('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $2)', [userId, `${name}@notice.example`])
    await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')", [tenantId, userId, role])
  })
  return { tenantId, userId }
}
const post = (as: Member, path: string, body: unknown) => {
  who.session = as
  return new Request(`${ORIGIN}${path}`, { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify(body) })
}
const params = <T>(p: T) => ({ params: Promise.resolve(p) })
const submitted = async () => {
  const created = await createQuote(
    post(sales, '/api/merchant/quotes', {
      currency: 'USD',
      locale: 'en',
      lines: [{ description: 'Lamp', quantity: '7', unit: 'pcs', unitPriceMinor: '7777' }],
    }),
  )
  const quoteId = ((await created.json()) as { quote: { id: string } }).quote.id
  const res = await submit(post(sales, `/api/merchant/quotes/${quoteId}/submit-approval`, {}), params({ quoteId }))
  return { quoteId, approvalId: ((await res.json()) as { approvalId: string }).approvalId }
}
const decideAs = async (as: Member, approvalId: string, decision: string, reason?: string) =>
  (await decide(post(as, `/api/merchant/workflows/approvals/${approvalId}`, { decision, reason }), params({ approvalId }))).status
/** What the drawer shows this member about one quote, oldest first. */
const told = async (as: Member, quoteId: string) => {
  who.session = as
  const body = (await (await inbox()).json()) as { items: unknown[] }
  const parsed = parseNotificationsPayload(body)
  if (!parsed) throw new Error('unreadable inbox')
  const about = parsed.items.filter((i) => i.quoteApproval?.quoteId === quoteId)
  return toNotificationViewItems(about, copy)
    .reverse()
    .map((i) => ({ title: i.title, href: i.targetHref }))
}
const age = (approvalId: string, expiresIn: string) =>
  platform(async (tx) => {
    await tx.query('UPDATE approval_request SET expires_at = now() + $2::interval WHERE id = $1::uuid', [approvalId, expiresIn])
  })
const sweep = () => sweepNotifications(testDb.db)

beforeAll(async () => {
  testDb = await createTestDb()
  who.getDb.mockResolvedValue(createEntryDb(testDb.appDriver, 'admin'))
  owner = await provision('owner@notice.example', 'notice-a')
  other = await provision('owner-b@notice.example', 'notice-b')
  admin = await member(owner.tenantId, 'ADMIN')
  sales = await member(owner.tenantId, 'SALES')
  finance = await member(owner.tenantId, 'FINANCE')
}, 120_000)

afterAll(async () => {
  await testDb.close()
})

describe('quote approval notifications', () => {
  it('tells the members who may decide, with a link and no amount, and the author the decision and reason', async () => {
    const granted = await member(owner.tenantId, 'SALES', 'granted')
    await platform(async (tx) => {
      await tx.query(
        `INSERT INTO role_grant (tenant_id, membership_id, permission, granted_by)
         SELECT tenant_id, id, 'quote.send', $2::uuid FROM membership WHERE user_id = $1::uuid`,
        [granted.userId, owner.userId],
      )
    })
    const { quoteId, approvalId } = await submitted()
    const asked = [{ title: 'A quote is waiting for your approval', href: '/automation/approvals' }]
    expect(await told(owner, quoteId)).toEqual(asked)
    expect(await told(admin, quoteId)).toEqual(asked)
    expect(await told(granted, quoteId)).toEqual(asked)
    for (const nobody of [sales, finance, other]) expect(await told(nobody, quoteId)).toEqual([])
    const payloads = await platform(async (tx) => (await tx.query<{ p: string }>('SELECT payload::text AS p FROM notification')).rows)
    expect(payloads.map((r) => r.p).join()).not.toMatch(/7777|54439/)

    expect(await decideAs(owner, approvalId, 'REJECT', 'price too low')).toBe(200)
    expect(await told(sales, quoteId)).toEqual([{ title: 'Your quote was rejected: price too low', href: `/quotes/editor/${quoteId}` }])
  })

  it('tells the author about an approval, from the queue or by sending the quote directly', async () => {
    const approved = [{ title: 'Your quote was approved and issued', href: expect.stringContaining('/quotes/editor/') }]
    const first = await submitted()
    expect(await decideAs(admin, first.approvalId, 'APPROVE')).toBe(200)
    expect(await told(sales, first.quoteId)).toEqual(approved)

    const second = await submitted()
    const seen = await testDb.db.asTenant({ ...owner, actor: 'MEMBER', readOnly: true }, async (tx) =>
      (await tx.query<{ at: Date }>('SELECT updated_at AS at FROM quote WHERE id = $1::uuid', [second.quoteId])).rows[0]?.at.toISOString(),
    )
    const body = { expectedUpdatedAt: seen }
    expect((await send(post(owner, `/api/merchant/quotes/${second.quoteId}/send`, body), params({ quoteId: second.quoteId }))).status).toBe(200)
    expect(await told(sales, second.quoteId)).toEqual(approved)
  })

  it('reminds the deciders once before expiry, then closes the request unsent and tells the author', async () => {
    const { quoteId, approvalId } = await submitted()
    await sweep()
    expect(await told(owner, quoteId)).toHaveLength(1)
    await age(approvalId, '23 hours')
    await sweep()
    await sweep()
    expect((await told(owner, quoteId)).map((n) => n.title)).toEqual(['A quote is waiting for your approval', 'A quote approval request expires soon'])
    expect(await told(sales, quoteId)).toEqual([])

    await age(approvalId, '-1 minute')
    await sweep()
    await sweep()
    expect(await told(sales, quoteId)).toEqual([{ title: 'Nobody decided in time: your quote was not sent', href: `/quotes/editor/${quoteId}` }])
    const state = await platform(
      async (tx) =>
        (
          await tx.query<{ request: string; run: string; quote: string }>(
            `SELECT a.status AS request, r.status AS run, q.status AS quote FROM approval_request a
               JOIN workflow_run r ON r.id = a.run_id JOIN quote q ON q.id = a.subject_id WHERE a.id = $1::uuid`,
            [approvalId],
          )
        ).rows[0],
    )
    expect(state).toEqual({ request: 'EXPIRED', run: 'CANCELLED', quote: 'DRAFT' })
  })
})
