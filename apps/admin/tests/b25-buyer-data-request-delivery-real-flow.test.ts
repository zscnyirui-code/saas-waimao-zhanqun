// I5-04 / C10-06: a data request sent from a merchant's public site reaches that merchant (bell, mail, privacy page with a
// deadline), the buyer gets one acknowledgement, and the merchant files the existing export/erasure step from it.
// Real storefront worker, migrations, database entries, notification sweep and route handlers; only the session and the
// mail provider are supplied.
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import {
  computeMerchantTotpCodeAt,
  confirmMerchantTotpFactorInDb,
  enrollMerchantTotpFactorInDb,
} from '../../../packages/db-repositories/src/merchant-auth-pg.ts'
import { createPlatformBackendRuntime } from '../../../packages/orchestration/src/index.ts'
import { createStorefrontWorker } from '../../storefront-worker/src/index.ts'

const ctx = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session }))

import { GET as bell } from '@/app/api/notifications/route'
import { POST as markAnswered } from '@/app/api/privacy/buyer-requests/[requestId]/answer/route'
import { POST as fileStep } from '@/app/api/privacy/buyer-requests/[requestId]/route'
import { GET as list } from '@/app/api/privacy/requests/route'
import { totpEnv } from '@/server/auth'
import { sweepNotifications } from '@/server/notification-sweep'

const ORIGIN = 'https://admin.neutral-host.test'
const DAY = 86_400_000
const uid = (n: number) => `b2500000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [A, B, OWNER, EDITOR, VIEWER, OTHER_OWNER, STAFF] = [1, 2, 11, 12, 13, 14, 21].map(uid) as [string, string, string, string, string, string, string]
const BUYER = 'hannah@buyer.example.invalid'

interface BuyerRequest {
  id: string
  kind: string
  status: string
  requesterName: string | null
  requesterEmail: string | null
  note: string
  createdAt: string
  dueAt: string
  hasRecord: boolean
  step: { action: string; status: string } | null
  outcomeNote: string | null
}

describe('I5-04 a public data request reaches the merchant', () => {
  let tdb: TestDb
  let submit: (tenantId: string, body: Record<string, unknown>) => Promise<number>
  const mails: { to: string; subject: string; text: string }[] = []

  const rows = <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(sql, params)).rows
    })
  const read = async (userId: string, tenantId = A) => {
    ctx.session = { tenantId, userId }
    const res = await list()
    expect(res.status).toBe(200)
    return (await res.json()) as { buyerRequests: BuyerRequest[] }
  }
  const events = async (userId: string, tenantId = A) => {
    ctx.session = { tenantId, userId }
    return ((await (await bell()).json()) as { items: { eventType: string }[] }).items.map((i) => i.eventType)
  }
  const toAddress = (address: string) => mails.filter((m) => m.to === address)
  const erase = {
    requestType: 'ERASURE',
    requesterName: 'Hannah Koch',
    requesterEmail: BUYER,
    details: 'Please erase my enquiry.',
    idempotencyKey: 'b25-buyer-request-0001',
  }

  beforeAll(async () => {
    vi.stubEnv('APP_PROFILE', 'local')
    vi.stubEnv('SESSION_SECRET', 'test-only-session-material-0123456789')
    vi.stubEnv('RESEND_API_KEY', randomUUID())
    vi.stubEnv('RESEND_FROM_EMAIL', 'no-reply@platform.test')
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: { body: string }) => {
        const sent = JSON.parse(init.body) as { to: string | string[]; subject: string; text: string }
        mails.push({ to: [sent.to].flat()[0] as string, subject: sent.subject, text: sent.text })
        return Response.json({ id: `mail-${mails.length}` })
      }),
    )
    tdb = await createTestDb()
    ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    for (const [id, slug] of [
      [A, 'b25-a'],
      [B, 'b25-b'],
    ]) {
      await rows(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $2, $2, $2, 'MY', 'lighting', '1.0', 'ACTIVE')`,
        [id, slug],
      )
    }
    for (const [id, tenant, role] of [
      [OWNER, A, 'OWNER'],
      [EDITOR, A, 'EDITOR'],
      [VIEWER, A, 'VIEWER'],
      [OTHER_OWNER, B, 'OWNER'],
      [STAFF, null, null],
    ]) {
      await rows(`INSERT INTO user_account (id, email, display_name, preferred_locale) VALUES ($1, $2, $2, 'en')`, [id, `${id}@t.test`])
      if (tenant) await rows("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')", [tenant, id, role])
    }
    await rows('INSERT INTO contact (tenant_id, name, email) VALUES ($1, $2, $3), ($4, $2, $3)', [A, 'Hannah', BUYER, B])

    const runtime = createPlatformBackendRuntime()
    const hosts = new Map<string, string>()
    for (const [tenantId, slug] of [
      [A, 'b25-a'],
      [B, 'b25-b'],
    ] as const) {
      hosts.set(tenantId, runtime.siteEngine.allocatePlatformSubdomain(tenantId, slug))
      await runtime.siteEngine.publishStaticRelease({
        tenantId,
        releaseId: `rel-${slug}`,
        trustLevel: 'T0',
        servingState: 'NORMAL',
        files: { 'index.html': { content: '<!doctype html><title>t</title>', contentType: 'text/html; charset=utf-8' } },
      })
    }
    const worker = createStorefrontWorker({ runtime, pgEdge: { edgeDb: createEntryDb(tdb.appDriver, 'edge') } })
    submit = async (tenantId, body) =>
      (
        await worker.fetch(
          new Request(`https://${hosts.get(tenantId)}/_api/dsar`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
          }),
        )
      ).status
    expect(await submit(A, erase)).toBe(202)
    expect(await submit(A, erase)).toBe(202)
  }, 180_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    await tdb?.close()
  })

  it('acknowledges the buyer once, however often the form is sent, without repeating what was typed', async () => {
    await vi.waitFor(() => expect(toAddress(BUYER)).toHaveLength(1))
    await new Promise((done) => setTimeout(done, 200))
    expect(toAddress(BUYER)).toHaveLength(1)
    expect(toAddress(BUYER)[0]?.text).not.toContain('Please erase')
    expect(toAddress(BUYER)[0]?.text).not.toContain('Hannah')
  })

  it('shows the request with a 30 day deadline to its own merchant only', async () => {
    const [item] = (await read(OWNER)).buyerRequests as [BuyerRequest]
    expect(item).toMatchObject({ kind: 'erasure', status: 'RECEIVED', requesterName: 'Hannah Koch', requesterEmail: BUYER, hasRecord: true, step: null })
    expect(Date.parse(item.dueAt) - Date.parse(item.createdAt)).toBe(30 * DAY)
    expect((await read(OTHER_OWNER, B)).buyerRequests).toEqual([])
    expect((await read(EDITOR)).buyerRequests).toEqual([])
    expect((await read(VIEWER)).buyerRequests).toMatchObject([{ requesterName: null, requesterEmail: null }])
  })

  it('rings the bell and mails the owner once, even when the job runs twice; the other merchant hears nothing', async () => {
    expect(await events(OWNER)).toEqual(['privacy.request_received'])
    expect(await events(OTHER_OWNER, B)).toEqual([])
    const db = createEntryDb(tdb.appDriver, 'worker')
    await sweepNotifications(db)
    await sweepNotifications(db)
    expect(toAddress(`${OWNER}@t.test`)).toHaveLength(1)
    expect(toAddress(`${OWNER}@t.test`)[0]?.subject).toContain('buyer')
    expect(toAddress(`${OTHER_OWNER}@t.test`)).toEqual([])
  })

  it('files the existing erasure step after an authenticator code, once, and never across merchants', async () => {
    const db = createEntryDb(tdb.appDriver, 'admin')
    const code = async (userId: string) => {
      const { base32Key } = await enrollMerchantTotpFactorInDb(db, { userId, accountEmail: `${userId}@t.test`, env: totpEnv() })
      await confirmMerchantTotpFactorInDb(db, { userId, code: computeMerchantTotpCodeAt(base32Key, Date.now() - 30_000), env: totpEnv() })
      return computeMerchantTotpCodeAt(base32Key)
    }
    const [item] = (await read(OWNER)).buyerRequests as [BuyerRequest]
    const post = async (userId: string, tenantId: string, verificationCode: string) => {
      ctx.session = { tenantId, userId }
      return fileStep(
        new Request(`${ORIGIN}/api/privacy/buyer-requests/${item.id}`, {
          method: 'POST',
          headers: { origin: ORIGIN, 'content-type': 'application/json' },
          body: JSON.stringify({ verificationCode }),
        }),
        { params: Promise.resolve({ requestId: item.id }) },
      )
    }
    expect((await post(OTHER_OWNER, B, await code(OTHER_OWNER))).status).toBe(404)
    const ownerCode = await code(OWNER)
    expect((await post(OWNER, A, ownerCode === '000000' ? '111111' : '000000')).status).toBe(401)
    expect((await post(OWNER, A, ownerCode)).status).toBe(201)
    expect((await post(OWNER, A, ownerCode)).status).toBe(409)
    expect((await read(OWNER)).buyerRequests).toMatchObject([{ status: 'IN_PROGRESS', step: { action: 'erase', status: 'SUBMITTED' } }])
    expect(await rows('SELECT 1 AS n FROM ticket WHERE tenant_id = $1', [A])).toHaveLength(1)
    expect(await rows('SELECT 1 AS n FROM ticket WHERE tenant_id = $1', [B])).toHaveLength(0)
  })

  it('lets a handling role finish a request that needs no ticket, with a note, once; never an erasure that has a record', async () => {
    const send = async (requestType: string, requesterEmail: string, n: number) =>
      expect(await submit(A, { requestType, requesterEmail, idempotencyKey: `b25-answer-request-000${n}` })).toBe(202)
    await send('RECTIFICATION', BUYER, 1)
    await send('ERASURE', 'nobody@buyer.example.invalid', 2)
    await send('ERASURE', 'hannah@buyer.example.invalid', 3)
    const all = (await read(OWNER)).buyerRequests
    const find = (kind: string, email: string) => all.find((r) => r.kind === kind && r.requesterEmail === email && r.status === 'RECEIVED') as BuyerRequest
    const fix = find('rectification', BUYER)
    const stranger = find('erasure', 'nobody@buyer.example.invalid')
    const known = find('erasure', BUYER)
    const post = async (userId: string, tenantId: string, id: string, body: unknown) => {
      ctx.session = { tenantId, userId }
      return (
        await markAnswered(
          new Request(`${ORIGIN}/api/privacy/buyer-requests/${id}/answer`, {
            method: 'POST',
            headers: { origin: ORIGIN, 'content-type': 'application/json' },
            body: JSON.stringify(body),
          }),
          { params: Promise.resolve({ requestId: id }) },
        )
      ).status
    }
    const done = { note: 'Corrected the company name and replied by e-mail.', confirmed: true }
    expect(await post(VIEWER, A, fix.id, done)).toBe(403)
    expect(await post(EDITOR, A, fix.id, done)).toBe(403)
    expect(await post(OTHER_OWNER, B, fix.id, done)).toBe(404)
    expect(await post(OWNER, A, fix.id, { note: '  ', confirmed: true })).toBe(400)
    expect(await post(OWNER, A, fix.id, { note: done.note })).toBe(400)
    expect(await post(OWNER, A, known.id, done)).toBe(412)
    expect(await post(OWNER, A, fix.id, done)).toBe(200)
    expect(await post(OWNER, A, fix.id, done)).toBe(409)
    expect(await post(OWNER, A, stranger.id, done)).toBe(200)

    const after = (await read(OWNER)).buyerRequests
    expect(after.find((r) => r.id === fix.id)).toMatchObject({ status: 'COMPLETED', outcomeNote: done.note })
    expect(after.find((r) => r.id === known.id)).toMatchObject({ status: 'RECEIVED' })
    expect((await read(VIEWER)).buyerRequests.find((r) => r.id === fix.id)).toMatchObject({ outcomeNote: null })
    expect(await rows("SELECT actor_id FROM audit_log WHERE action = 'privacy.request.answer' AND target_id = $1", [fix.id])).toEqual([{ actor_id: OWNER }])
  })
})
