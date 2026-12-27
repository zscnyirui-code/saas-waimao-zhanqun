// E1-04 / H2-06: submit by a member who may not send, decide once by one who may. Real handlers, migrations and `admin` entry.
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const who = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: who.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => who.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))

import { PATCH as edit, GET as editor } from '@/app/api/merchant/quotes/[quoteId]/route'
import { POST as send } from '@/app/api/merchant/quotes/[quoteId]/send/route'
import { POST as submit } from '@/app/api/merchant/quotes/[quoteId]/submit-approval/route'
import { POST as createQuote } from '@/app/api/merchant/quotes/route'
import { POST as decide } from '@/app/api/merchant/workflows/approvals/[approvalId]/route'
import { GET as queue } from '@/app/api/merchant/workflows/runs/route'

const ORIGIN = 'https://admin.neutral-host.test'
type Member = { tenantId: string; userId: string }
let testDb: TestDb
let owner: Member
let sales: Member
let viewer: Member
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

async function member(tenantId: string, role: string, name = role.toLowerCase()): Promise<Member> {
  const userId = randomUUID()
  await testDb.db.asPlatform({ staffId: randomUUID(), reason: 'test member' }, async (tx) => {
    await tx.query('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $2)', [userId, `${name}@approval.example`])
    await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')", [tenantId, userId, role])
  })
  return { tenantId, userId }
}

const post = (as: Member, path: string, body: unknown, method = 'POST') => {
  who.session = as
  return new Request(`${ORIGIN}${path}`, { method, headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify(body) })
}
const params = <T>(p: T) => ({ params: Promise.resolve(p) })
const submitAs = async (as: Member, quoteId: string) => {
  const res = await submit(post(as, `/api/merchant/quotes/${quoteId}/submit-approval`, {}), params({ quoteId }))
  const body = (await res.json()) as { approvalId?: string }
  return { status: res.status, approvalId: body.approvalId ?? '' }
}
const decideAs = async (as: Member, approvalId: string, decision: 'APPROVE' | 'REJECT', reason?: string) => {
  const res = await decide(post(as, `/api/merchant/workflows/approvals/${approvalId}`, { decision, reason }), params({ approvalId }))
  return { status: res.status, body: (await res.json()) as { buyerViewUrl?: string } }
}
const view = async (as: Member, quoteId: string) => {
  who.session = as
  const res = await editor(new Request(`${ORIGIN}/api/merchant/quotes/${quoteId}`), params({ quoteId }))
  return (await res.json()) as { approval: { canSubmit: boolean; state: string | null; reason: string | null } }
}
const listed = async (as: Member) => {
  who.session = as
  return ((await (await queue()).json()) as { approvals: Array<{ id: string }> }).approvals.map((a) => a.id)
}
const offered = async (as: Member, approvalId: string) => {
  who.session = as
  const body = (await (await queue()).json()) as { approvals: Array<{ id: string; canDecide: boolean }> }
  return body.approvals.find((a) => a.id === approvalId)?.canDecide
}
const newQuote = async (as: Member = sales): Promise<string> => {
  const res = await createQuote(
    post(as, '/api/merchant/quotes', {
      currency: 'USD',
      locale: 'en',
      lines: [{ description: 'Lamp', quantity: '2', unit: 'pcs', unitPriceMinor: '1500' }],
    }),
  )
  if (res.status >= 300) throw new Error(`create ${res.status} ${await res.text()}`)
  return ((await res.json()) as { quote: { id: string } }).quote.id
}
const truth = (quoteId: string) =>
  testDb.db.asTenant({ tenantId: owner.tenantId, userId: owner.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const one = async <T>(sql: string) => (await tx.query<T & Record<string, unknown>>(sql, [quoteId])).rows
    return {
      quote: (await one<{ status: string }>('SELECT status FROM quote WHERE id = $1::uuid'))[0]?.status,
      versions: (await one('SELECT id FROM quote_version WHERE quote_id = $1::uuid')).length,
      requests: (await one<{ status: string }>('SELECT status FROM approval_request WHERE subject_id = $1::uuid ORDER BY created_at, id')).map((r) => r.status),
      runs: (await one<{ status: string }>("SELECT status FROM workflow_run WHERE trigger_info->>'quoteId' = $1 ORDER BY started_at, id")).map((r) => r.status),
    }
  })

beforeAll(async () => {
  testDb = await createTestDb()
  who.getDb.mockResolvedValue(createEntryDb(testDb.appDriver, 'admin'))
  owner = await provision('owner@approval.example', 'approval-a')
  other = await provision('owner-b@approval.example', 'approval-b')
  sales = await member(owner.tenantId, 'SALES')
  viewer = await member(owner.tenantId, 'VIEWER')
}, 120_000)

afterAll(async () => {
  await testDb.close()
})

describe('quote approval', () => {
  it('lets only an entitled member who is not the requester issue it, exactly once', async () => {
    const quoteId = await newQuote()
    expect((await view(sales, quoteId)).approval).toEqual({ canSubmit: true, state: null, reason: null })
    expect((await submitAs(viewer, quoteId)).status).toBe(403)
    expect((await submitAs(other, quoteId)).status).toBe(404)
    expect((await submitAs(owner, quoteId)).status).toBe(409)

    const first = await submitAs(sales, quoteId)
    expect(first.status).toBe(200)
    expect((await submitAs(sales, quoteId)).approvalId).toBe(first.approvalId)
    expect(await truth(quoteId)).toEqual({ quote: 'DRAFT', versions: 0, requests: ['PENDING'], runs: ['WAITING_APPROVAL'] })
    expect((await view(sales, quoteId)).approval.state).toBe('PENDING')
    expect(await listed(owner)).toContain(first.approvalId)
    expect(await offered(owner, first.approvalId)).toBe(true)
    expect(await listed(sales)).not.toContain(first.approvalId)
    expect(await listed(other)).not.toContain(first.approvalId)

    for (const who of [sales, viewer]) expect((await decideAs(who, first.approvalId, 'APPROVE')).status).toBe(403)
    expect((await decideAs(other, first.approvalId, 'APPROVE')).status).toBe(404)

    const both = await Promise.all([decideAs(owner, first.approvalId, 'APPROVE'), decideAs(owner, first.approvalId, 'APPROVE')])
    expect(both.map((r) => r.status).sort()).toEqual([200, 409])
    expect(both.find((r) => r.status === 200)?.body.buyerViewUrl).toContain('/quote?token=')
    expect((await decideAs(owner, first.approvalId, 'APPROVE')).status).toBe(409)
    expect(await truth(quoteId)).toEqual({ quote: 'SENT', versions: 1, requests: ['APPROVED'], runs: ['SUCCEEDED'] })
  })

  it('keeps a rejected quote an editable draft with the reason, and can be submitted again', async () => {
    const quoteId = await newQuote()
    const first = await submitAs(sales, quoteId)
    expect((await decideAs(owner, first.approvalId, 'REJECT', 'price too low')).status).toBe(200)
    expect((await decideAs(owner, first.approvalId, 'APPROVE')).status).toBe(409)
    expect((await view(sales, quoteId)).approval).toEqual({ canSubmit: true, state: 'REJECTED', reason: 'price too low' })
    expect(await truth(quoteId)).toEqual({ quote: 'DRAFT', versions: 0, requests: ['REJECTED'], runs: ['CANCELLED'] })
    const again = await submitAs(sales, quoteId)
    expect(again.approvalId).not.toBe(first.approvalId)
    expect((await view(sales, quoteId)).approval.state).toBe('PENDING')
  })

  it('withdraws the request when the draft is edited, so the old approval sends nothing', async () => {
    const quoteId = await newQuote()
    const first = await submitAs(sales, quoteId)
    const res = await edit(post(sales, `/api/merchant/quotes/${quoteId}`, { paymentTerms: '100% advance' }, 'PATCH'), params({ quoteId }))
    expect(res.status).toBe(200)
    expect((await decideAs(owner, first.approvalId, 'APPROVE')).status).toBe(409)
    expect(await listed(owner)).not.toContain(first.approvalId)
    expect(await truth(quoteId)).toEqual({ quote: 'DRAFT', versions: 0, requests: ['EXPIRED'], runs: ['CANCELLED'] })
  })

  it('refuses the send API to the author, and lets an admin approve after a change is submitted again', async () => {
    const quoteId = await newQuote()
    expect((await send(post(sales, `/api/merchant/quotes/${quoteId}/send`, {}), params({ quoteId }))).status).toBe(403)
    const first = await submitAs(sales, quoteId)
    expect((await send(post(sales, `/api/merchant/quotes/${quoteId}/send`, {}), params({ quoteId }))).status).toBe(403)
    const lines = [{ description: 'Lamp', quantity: '200', unit: 'pcs', unitPriceMinor: '900' }]
    expect((await edit(post(sales, `/api/merchant/quotes/${quoteId}`, { lines }, 'PATCH'), params({ quoteId }))).status).toBe(200)
    expect((await view(sales, quoteId)).approval.state).toBe(null)
    expect((await decideAs(owner, first.approvalId, 'APPROVE')).status).toBe(409)
    expect((await truth(quoteId)).versions).toBe(0)

    const again = await submitAs(sales, quoteId)
    const admin = await member(owner.tenantId, 'ADMIN')
    expect((await decideAs(admin, again.approvalId, 'APPROVE')).status).toBe(200)
    expect(await truth(quoteId)).toMatchObject({ quote: 'SENT', versions: 1, requests: ['EXPIRED', 'APPROVED'] })
  })

  it('never lets the requester decide their own request, even once granted the send permission', async () => {
    const author = await member(owner.tenantId, 'SALES', 'author')
    const quoteId = await newQuote(author)
    const first = await submitAs(author, quoteId)
    await testDb.db.asPlatform({ staffId: randomUUID(), reason: 'grant quote.send' }, async (tx) => {
      await tx.query(
        `INSERT INTO role_grant (tenant_id, membership_id, permission, granted_by)
         SELECT tenant_id, id, 'quote.send', $3::uuid FROM membership WHERE tenant_id = $1::uuid AND user_id = $2::uuid`,
        [author.tenantId, author.userId, owner.userId],
      )
    })
    expect(await offered(author, first.approvalId)).toBe(false)
    expect((await decideAs(author, first.approvalId, 'APPROVE')).status).toBe(403)
    expect((await decideAs(author, first.approvalId, 'REJECT', 'mine')).status).toBe(403)
    expect(await truth(quoteId)).toMatchObject({ quote: 'DRAFT', versions: 0, requests: ['PENDING'] })
  })

  it('sends nothing for an expired request and accepts a new submission', async () => {
    const quoteId = await newQuote()
    const first = await submitAs(sales, quoteId)
    await testDb.db.asPlatform({ staffId: randomUUID(), reason: 'age the request' }, async (tx) => {
      await tx.query("UPDATE approval_request SET expires_at = now() - interval '1 minute' WHERE id = $1::uuid", [first.approvalId])
    })
    expect((await decideAs(owner, first.approvalId, 'APPROVE')).status).toBe(409)
    expect(await listed(owner)).not.toContain(first.approvalId)
    expect((await submitAs(sales, quoteId)).approvalId).not.toBe(first.approvalId)
    expect((await truth(quoteId)).versions).toBe(0)
  })
})
