// #113 /settings/tickets: the member reads a staff reply, answers, closes and reopens. Real route handlers, migrations and
// `admin` database entry; only the session is supplied. Staff replies are written as app_platform.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const ctx = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session }))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }) }))

import { POST as feedback } from '@/app/api/help/feedback/route'
import { POST as reply } from '@/app/api/support/tickets/[ticketId]/messages/route'
import { GET as thread } from '@/app/api/support/tickets/[ticketId]/route'
import { PATCH as setStatus } from '@/app/api/support/tickets/[ticketId]/status/route'
import { POST as create } from '@/app/api/support/tickets/route'

const ORIGIN = 'https://admin.neutral-host.test'
const uid = (n: number) => `a7130000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [A, B] = [uid(1), uid(2)]
const [OWNER, COLLEAGUE, VIEWER, OUTSIDER] = [uid(11), uid(12), uid(13), uid(14)]
const as = (userId: string, tenantId = A) => {
  ctx.session = { tenantId, userId }
}
const req = (method: string, body?: unknown, headers: Record<string, string> = {}) =>
  new Request(`${ORIGIN}/api/x`, {
    method,
    headers: { origin: ORIGIN, ...(body ? { 'content-type': 'application/json' } : {}), ...headers },
    ...(body ? { body: JSON.stringify(body) } : {}),
  })

describe('#113 support tickets', () => {
  let tdb: TestDb
  let ticketId = ''
  const at = () => ({ params: Promise.resolve({ ticketId }) })
  const read = async () => {
    const res = await thread(req('GET'), at())
    return { code: res.status, body: (await res.json()) as { status: string; messages: { authorType: string; body: string }[] } }
  }
  const say = (body: string, key: string) => reply(req('POST', { body, idempotencyKey: key }), at())
  const platform = <T>(sql: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(sql, params)).rows
    })

  beforeAll(async () => {
    tdb = await createTestDb()
    ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    for (const [id, slug] of [
      [A, 'acme'],
      [B, 'other'],
    ]) {
      await platform(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $2, $2, $2, 'MY', 'lighting', '1.0', 'ACTIVE')`,
        [id, slug],
      )
    }
    for (const [id, tenant, role] of [
      [OWNER, A, 'OWNER'],
      [COLLEAGUE, A, 'SALES'],
      [VIEWER, A, 'VIEWER'],
      [OUTSIDER, B, 'OWNER'],
    ]) {
      await platform('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $2)', [id, `${id}@t.test`])
      await platform("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')", [tenant, id, role])
    }
  }, 120_000)

  afterAll(async () => {
    await tdb?.close()
  })

  it('shows the staff reply to the member who opened the ticket, and nobody else', async () => {
    as(OWNER)
    const made = await create(req('POST', { category: 'SITE', subject: 'Certificate', body: 'Please check', idempotencyKey: 'k1' }))
    ticketId = ((await made.json()) as { id: string }).id
    await platform("INSERT INTO ticket_message (tenant_id, ticket_id, author_type, author_id, body) VALUES ($1, $2, 'STAFF', $3, 'We fixed it')", [
      A,
      ticketId,
      OUTSIDER,
    ])
    await platform("UPDATE ticket SET status = 'WAITING_CUSTOMER' WHERE id = $1", [ticketId])
    const mine = await read()
    expect(mine.code).toBe(200)
    expect(mine.body.messages.map((m) => [m.authorType, m.body])).toEqual([
      ['USER', 'Please check'],
      ['STAFF', 'We fixed it'],
    ])
    for (const [user, tenant] of [
      [COLLEAGUE, A],
      [OUTSIDER, B],
    ] as const) {
      as(user, tenant)
      expect((await read()).code).toBe(404)
      expect((await say('intrude', 'x')).status).toBe(404)
      expect((await setStatus(req('PATCH', { status: 'CLOSED' }), at())).status).toBe(404)
    }
  })

  it('replies once per key, closes, refuses replies while closed, and reopens', async () => {
    as(OWNER)
    expect((await reply(req('POST', { body: 'x', idempotencyKey: 'o' }, { origin: 'https://evil.example' }), at())).status).toBe(403)
    expect((await say('Thank you', 'r1')).status).toBe(201)
    expect((await say('Thank you', 'r1')).status).toBe(200)
    expect((await say('Something else', 'r1')).status).toBe(409)
    expect((await read()).body).toMatchObject({ status: 'OPEN', messages: [{}, {}, { authorType: 'USER', body: 'Thank you' }] })
    expect((await setStatus(req('PATCH', { status: 'CLOSED' }), at())).status).toBe(200)
    expect((await say('late', 'r2')).status).toBe(409)
    expect((await read()).body.status).toBe('CLOSED')
    expect((await setStatus(req('PATCH', { status: 'OPEN' }), at())).status).toBe(200)
    expect((await read()).body.status).toBe('OPEN')
  })

  it('lets a viewer change nothing', async () => {
    await platform("UPDATE membership SET role = 'VIEWER' WHERE user_id = $1", [OWNER])
    as(OWNER)
    expect((await read()).body).toMatchObject({ canWrite: false })
    expect((await say('no', 'r3')).status).toBe(403)
    expect((await setStatus(req('PATCH', { status: 'CLOSED' }), at())).status).toBe(403)
  })

  it('records help guide feedback once', async () => {
    await platform(
      `INSERT INTO help_article (slug, locale, kind, title, body_md, context_keys, status, published_at)
       VALUES ('bind-domain', 'en', 'GUIDE', 't', 'b', ARRAY['task:bind_domain'], 'PUBLISHED', now() - interval '1 day')`,
    )
    as(VIEWER)
    const send = (reason: string) =>
      feedback(req('POST', { slug: 'bind-domain', context: 'task:bind_domain', reason, comment: 'step 2', idempotencyKey: 'f1' }, { 'accept-language': 'en' }))
    expect((await send('OUTDATED')).status).toBe(201)
    expect((await send('OUTDATED')).status).toBe(200)
    expect((await send('INCOMPLETE')).status).toBe(409)
    expect(await platform('SELECT user_id, reason, comment FROM feedback')).toEqual([{ user_id: VIEWER, reason: 'OTHER', comment: 'OUTDATED: step 2' }])
  })
})
