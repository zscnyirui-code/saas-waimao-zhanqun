// E1-01: retry a private operation after a fresh local login, not a second HTTP call in a mocked session.
import { randomUUID } from 'node:crypto'
import { createTestDb } from '@platform/db/testing'
import { afterEach, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { POST } from '../src/app/api/merchant/inquiries/[inquiryId]/quote-drafts/route'
import { completeEmailLogin, endSession, SESSION_COOKIE, startEmailLogin } from '../src/server/auth'
import { currentSession } from '../src/server/session'

const { jar, getDb } = vi.hoisted(() => ({ jar: new Map<string, string>(), getDb: vi.fn() }))
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (name: string) => (jar.has(name) ? { value: jar.get(name) } : undefined) }),
}))
vi.mock('@/server/db', () => ({ getDb }))

async function open(email: string) {
  const challenge = await startEmailLogin(email)
  const signed = await completeEmailLogin(challenge.challengeId, challenge.devCode ?? '')
  if (!signed) throw new Error('Local test login unavailable')
  jar.set(SESSION_COOKIE, signed.token)
  const member = await currentSession()
  if (!member) throw new Error('Missing local member')
  expect(member).toStrictEqual({ tenantId: signed.tenantId, userId: signed.userId })
  return member
}

async function signOut() {
  await endSession(jar.get(SESSION_COOKIE))
  jar.clear()
}

afterEach(async () => {
  await signOut()
  getDb.mockReset()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

async function submit(inquiryId: string, idempotencyKey: string) {
  const origin = 'https://merchant.example.test'
  const request = new Request(origin + '/api/merchant/inquiries/' + inquiryId + '/quote-drafts', {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json' },
    body: JSON.stringify({ currency: 'JPY', idempotencyKey }),
  })
  const response = await POST(request, { params: Promise.resolve({ inquiryId }) })
  expect(response.status).toBe(200)
  expect(response.headers.get('cache-control')).toMatch(/private, no-store/)
  const receipt = await response.json()
  expect(receipt).toStrictEqual({ id: expect.any(String), status: 'DRAFT' })
  return receipt.id as string
}

it.each(['pglite', 'bridge'] as const)(
  '同一接单成员重新登录后原操作返回原草稿，新操作独立创建 (%s)',
  async (engine) => {
    vi.stubEnv('APP_PROFILE', 'local')
    const network = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('No external requests in this fixture'))
    const t = await createTestDb({ engine, files: loadMigrations(), cache: false })
    try {
      getDb.mockImplementation(async () => createEntryDb(t.appDriver, 'admin'))
      const email = 'quote-session-' + randomUUID() + '@example.test'
      const member = await open(email)
      const { tenantId, userId } = member
      const inquiryId = randomUUID()
      await t.admin.transaction(async (tx) => {
        await tx.query('SET LOCAL ROLE app_platform')
        await tx.query(
          "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES($1,'quote-session','Example','示例','VN','lighting','1.0','ACTIVE')",
          [tenantId],
        )
        await tx.query("INSERT INTO user_account(id,email,display_name) VALUES($1,$2,'Sales')", [userId, email])
        await tx.query("INSERT INTO membership(tenant_id,user_id,role,status) VALUES($1,$2,'SALES','ACTIVE')", [tenantId, userId])
        await tx.query(
          "INSERT INTO inquiry(id,tenant_id,assignee_id,channel,message,buyer_email) VALUES ($1,$2,$3,'WEB_FORM','Synthetic request','fixture@example.test')",
          [inquiryId, tenantId, userId],
        )
      })

      const snapshot = () =>
        t.admin.transaction(async (tx) => {
          await tx.query('SET LOCAL ROLE app_platform')
          const quotes = await tx.query(
            `SELECT id, created_by, inquiry_id, kind, status, currency, number, sent_at, public_token_hash, xmin::text AS stamp
           FROM quote WHERE tenant_id=$1 ORDER BY id`,
            [tenantId],
          )
          const audits = await tx.query(
            'SELECT actor_type, actor_id, action, target_type, target_id, metadata, xmin::text AS stamp FROM audit_log WHERE tenant_id=$1 ORDER BY target_id',
            [tenantId],
          )
          const source = await tx.query(
            `SELECT id, assignee_id, status, first_replied_at, xmin::text AS stamp,
            (SELECT count(*)::int FROM quote_line WHERE tenant_id=$1) AS lines,
            (SELECT count(*)::int FROM outbound_message WHERE tenant_id=$1) AS messages,
            (SELECT count(*)::int FROM event_outbox WHERE tenant_id=$1) AS events
           FROM inquiry WHERE tenant_id=$1`,
            [tenantId],
          )
          return { quotes: quotes.rows, audits: audits.rows, source: source.rows }
        })

      const before = await snapshot()
      expect(before).toStrictEqual({
        quotes: [],
        audits: [],
        source: [{ id: inquiryId, assignee_id: userId, status: 'NEW', first_replied_at: null, stamp: expect.any(String), lines: 0, messages: 0, events: 0 }],
      })
      const expected = (ids: string[]) => ({
        quotes: ids.map((id) => ({
          id,
          created_by: userId,
          inquiry_id: inquiryId,
          kind: 'QUOTE',
          status: 'DRAFT',
          currency: 'JPY',
          number: null,
          sent_at: null,
          public_token_hash: null,
          stamp: expect.any(String),
        })),
        audits: ids.map((id) => ({
          actor_type: 'USER',
          actor_id: userId,
          action: 'quote.created',
          target_type: 'quote',
          target_id: id,
          metadata: {},
          stamp: expect.any(String),
        })),
        source: before.source,
      })
      const operation = randomUUID()
      const first = await submit(inquiryId, operation)
      const saved = await snapshot()
      expect(saved).toStrictEqual(expected([first]))

      await signOut()
      expect(await open(email)).toStrictEqual(member)
      expect(await submit(inquiryId, operation)).toBe(first)
      expect(await snapshot()).toStrictEqual(saved)

      const second = await submit(inquiryId, randomUUID())
      expect(second).not.toBe(first)
      expect(await snapshot()).toStrictEqual(expected([first, second].sort()))
      expect(network).not.toHaveBeenCalled()
    } finally {
      await t.close()
    }
  },
  120_000,
)
