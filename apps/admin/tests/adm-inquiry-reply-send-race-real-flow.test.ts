// D3-02 / D3-05: the send request itself. A colleague's save with an open price mark that lands while a send is under way is
// not mailed, whichever step it lands on, and callers that give no version keep the behaviour they had. Real handlers and
// database; only the mail provider's HTTP endpoint is a stub.
//
// PGlite has one connection, so two transactions cannot truly overlap. The colleague's save is committed before each
// transaction of the request in turn, and written just before each transaction takes its first row lock, which is what a
// READ COMMITTED transaction sees when another one commits at that moment. Waiting on a held lock is not covered.
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Db, Tx } from '../../../packages/db/src/client.ts'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

type Session = { tenantId: string; userId: string }

const ctx = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session }))

import { PUT } from '@/app/api/merchant/inquiries/[inquiryId]/reply-draft/route'
import { POST } from '@/app/api/merchant/inquiries/[inquiryId]/reply-send/route'

const ORIGIN = 'https://admin.neutral-host.test'
const CLEAN = 'Unit price: USD 9.'
const MARKS = ['Unit price: [TBD].', '单价：[待确认]。']
/** More transactions than one send request opens. */
const STEPS = [1, 2, 3, 4, 5, 6, 7, 8]

describe('one send request', () => {
  let tdb: TestDb
  let db: Db
  let owner: Session
  let colleague: Session
  let outsider: Session
  const accepted: string[] = []

  const sql = <T extends Record<string, unknown>>(text: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(text, params)).rows
    })

  async function member(email: string, role: string, tenantId: string): Promise<Session> {
    const [user] = await sql<{ id: string }>('INSERT INTO user_account (email, display_name) VALUES ($1, $1) RETURNING id', [email])
    await sql(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')`, [tenantId, user?.id, role])
    return { tenantId, userId: user?.id ?? '' }
  }
  async function workspace(slug: string) {
    const [tenant] = await sql<{ id: string }>(
      `INSERT INTO tenant (slug, legal_name, display_name_zh, country, status) VALUES ($1, $1, $1, 'CN', 'ONBOARDING') RETURNING id`,
      [slug],
    )
    return tenant?.id ?? ''
  }

  const call = (handler: typeof PUT, method: string, id: string, body: unknown) =>
    handler(new Request(`${ORIGIN}/api/x`, { method, headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify(body) }), {
      params: Promise.resolve({ inquiryId: id }),
    })
  const save = async (id: string, body: string) => {
    const res = await call(PUT, 'PUT', id, { language: 'en', subject: 'Re: lamps', body, pendingFields: [] })
    return { status: res.status, draftId: res.ok ? ((await res.json()) as { draft: { id: string } }).draft.id : '' }
  }
  const send = async (id: string, draftId: string) => (await call(POST, 'POST', id, { draftId, idempotencyKey: `send-key-${randomUUID()}` })).status

  async function inquiry() {
    const [row] = await sql<{ id: string }>(
      `INSERT INTO inquiry (tenant_id, channel, buyer_email, message) VALUES ($1, 'MANUAL', 'buyer@lumen.example', 'hi') RETURNING id`,
      [owner.tenantId],
    )
    return row?.id ?? ''
  }
  const outbound = async (id: string) =>
    (await sql<{ body_text: string }>('SELECT body_text FROM outbound_message WHERE inquiry_id = $1 ORDER BY created_at', [id])).map((r) => r.body_text)
  const drafts = (id: string) => sql<{ status: string; body: string }>('SELECT status, body FROM reply_draft WHERE inquiry_id = $1 ORDER BY created_at', [id])

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    vi.stubEnv('RESEND_API_KEY', 'x'.repeat(8))
    vi.stubEnv('RESEND_FROM_EMAIL', 'inquiries@mail.platform.example')
    vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
      accepted.push((JSON.parse(init.body) as { text: string }).text)
      return Response.json({ id: `msg_${randomUUID()}` })
    })
    tdb = await createTestDb()
    db = createEntryDb(tdb.appDriver, 'admin')
    const tenant = await workspace('race-a')
    owner = await member('owner@race-a.test', 'OWNER', tenant)
    colleague = await member('colleague@race-a.test', 'ADMIN', tenant)
    outsider = await member('owner@race-b.test', 'OWNER', await workspace('race-b'))
  }, 120_000)

  beforeEach(() => {
    ctx.getDb.mockResolvedValue(db)
    ctx.session = owner
    accepted.length = 0
  })

  afterAll(async () => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    await tdb?.close()
  })

  /** Runs the send with `hook` around every transaction it opens; returns how many there were. */
  async function sendWith(id: string, draftId: string, hook: (n: number, tx: Tx | null) => Promise<Tx | null>) {
    let opened = 0
    ctx.getDb.mockResolvedValue({
      ...db,
      asTenant: async (who: Parameters<Db['asTenant']>[0], fn: (tx: Tx) => Promise<unknown>) => {
        opened += 1
        const n = opened
        await hook(n, null)
        return db.asTenant(who, async (tx) => fn((await hook(n, tx)) ?? tx))
      },
    })
    const status = await send(id, draftId)
    ctx.getDb.mockResolvedValue(db)
    return { status, opened }
  }

  /** The mark may only stay unsent: either the send was refused, or the clean text had already gone out. */
  async function expectNoMarkMailed(id: string, status: number, mark: string) {
    const rows = await outbound(id)
    expect(rows).not.toContain(mark)
    expect(accepted).not.toContain(mark)
    expect(rows).toEqual(status === 200 ? [CLEAN] : [])
    expect(accepted).toEqual(rows)
    expect((await drafts(id)).filter((d) => d.status === 'SENT').map((d) => d.body)).toEqual(rows)
    if (status !== 200) expect(status).toBe(409)
  }

  it.each(MARKS.flatMap((mark) => STEPS.map((step) => [mark, step] as const)))('does not mail "%s" saved before its transaction %i', async (mark, step) => {
    const id = await inquiry()
    const { draftId } = await save(id, CLEAN)
    let landed = false
    const { status, opened } = await sendWith(id, draftId, async (n, tx) => {
      if (n !== step || tx) return null
      landed = true
      ctx.session = colleague
      const before = ctx.getDb.getMockImplementation()
      ctx.getDb.mockResolvedValue(db)
      expect((await save(id, mark)).status).toBe(200)
      if (before) ctx.getDb.mockImplementation(before)
      ctx.session = owner
      return null
    })
    expect(landed).toBe(step <= opened)
    expect(opened).toBeLessThan(STEPS.length)
    if (step === 1) expect(status).toBe(409)
    await expectNoMarkMailed(id, status, mark)
  })

  it.each(STEPS)('does not mail a mark that lands right before transaction %i takes its first row lock', async (step) => {
    const mark = 'Unit price: [TBD].'
    const id = await inquiry()
    const { draftId } = await save(id, CLEAN)
    const { status } = await sendWith(id, draftId, async (n, tx) => {
      if (n !== step || !tx) return null
      let landed = false
      return new Proxy(tx, {
        get(target, key) {
          const own = Reflect.get(target, key) as unknown
          if (key !== 'query') return typeof own === 'function' ? own.bind(target) : own
          return async (text: string, params?: unknown[]) => {
            if (!landed && /FOR\s+(NO\s+KEY\s+)?UPDATE/i.test(text)) {
              landed = true
              await target.query(`UPDATE reply_draft SET body = $2 WHERE tenant_id = app_tenant_id() AND id = $1::uuid AND status = 'DRAFT'`, [draftId, mark])
            }
            return target.query(text, params)
          }
        },
      })
    })
    await expectNoMarkMailed(id, status, mark)
  })

  it('keeps the contract for callers that give no version: the last save wins, a draft goes out once, a new draft can follow', async () => {
    const id = await inquiry()
    const first = await save(id, 'one')
    ctx.session = colleague
    expect(await save(id, 'two')).toEqual({ status: 200, draftId: first.draftId })
    ctx.session = owner
    expect(await send(id, first.draftId)).toBe(200)
    expect(await send(id, first.draftId)).toBe(409)
    expect(await send(id, first.draftId)).toBe(409)
    expect(await outbound(id)).toEqual(['two'])

    const second = await save(id, 'three')
    expect(second.draftId).not.toBe(first.draftId)
    expect(await send(id, second.draftId)).toBe(200)
    expect(await outbound(id)).toEqual(['two', 'three'])
    expect(accepted).toEqual(['two', 'three'])
  })

  it('lets another workspace neither replace nor send the reply', async () => {
    const id = await inquiry()
    const { draftId } = await save(id, CLEAN)
    ctx.session = outsider
    expect((await save(id, 'taken over')).status).toBe(404)
    expect(await send(id, draftId)).toBe(404)
    expect(await outbound(id)).toEqual([])
    expect(await drafts(id)).toEqual([{ status: 'DRAFT', body: CLEAN }])
  })
})
