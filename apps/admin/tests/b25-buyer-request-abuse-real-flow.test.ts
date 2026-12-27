// I5-04: the public data request form names any address, so it must not turn into a mail cannon: no mail to the
// do-not-send list, a per-visitor limit, a daily acknowledgement cap, one owner mail an hour, and no request out of sight.
// Real storefront worker, migrations, database entries, notification sweep and route handlers.
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import { createPlatformBackendRuntime } from '../../../packages/orchestration/src/index.ts'
import { createStorefrontWorker } from '../../storefront-worker/src/index.ts'

const ctx = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session }))

import { GET as list } from '@/app/api/privacy/requests/route'
import { resolveEventRouteAndCategory } from '@/components/ui/notification-drawer-model'
import { sweepNotifications } from '@/server/notification-sweep'

const uid = (n: number) => `b2600000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [A, B, OWNER, OTHER_OWNER] = [1, 2, 11, 12].map(uid) as [string, string, string, string]
const STOPPED = 'stop@buyer.example.invalid'

describe('I5-04 the public data request form cannot be used to mail people or hide requests', () => {
  let tdb: TestDb
  let submit: (tenantId: string, n: number, email: string, ip: string) => Promise<number>
  const mails: { to: string }[] = []
  const acks: string[] = []
  const statuses: number[] = []

  const rows = <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(sql, params)).rows
    })
  const toAddress = (address: string) => mails.filter((m) => m.to === address)
  const strangers = () => mails.filter((m) => m.to.endsWith('@else.example.invalid'))
  const settle = () => new Promise((done) => setTimeout(done, 1_000))

  beforeAll(async () => {
    vi.stubEnv('APP_PROFILE', 'local')
    vi.stubEnv('SESSION_SECRET', 'test-only-session-material-0123456789')
    vi.stubEnv('RESEND_API_KEY', randomUUID())
    vi.stubEnv('RESEND_FROM_EMAIL', 'no-reply@platform.test')
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: { body: string }) => {
        const sent = JSON.parse(init.body) as { to: string | string[] }
        mails.push({ to: [sent.to].flat()[0] as string })
        return Response.json({ id: `mail-${mails.length}` })
      }),
    )
    tdb = await createTestDb()
    ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    const runtime = createPlatformBackendRuntime()
    const hosts = new Map<string, string>()
    for (const [tenantId, slug, owner] of [
      [A, 'b26-a', OWNER],
      [B, 'b26-b', OTHER_OWNER],
    ] as const) {
      await rows(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $2, $2, $2, 'MY', 'lighting', '1.0', 'ACTIVE')`,
        [tenantId, slug],
      )
      await rows(`INSERT INTO user_account (id, email, display_name, preferred_locale) VALUES ($1, $2, $2, 'en')`, [owner, `${owner}@t.test`])
      await rows("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [tenantId, owner])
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
    submit = async (tenantId, n, email, ip) =>
      (
        await worker.fetch(
          new Request(`https://${hosts.get(tenantId)}/_api/dsar`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'cf-connecting-ip': ip },
            body: JSON.stringify({ requestType: 'ACCESS', requesterEmail: email, idempotencyKey: `b26-request-${String(n).padStart(10, '0')}` }),
          }),
        )
      ).status

    await rows(`INSERT INTO suppression_list (tenant_id, email, reason) VALUES ($1, $2, 'UNSUBSCRIBE')`, [A, STOPPED])
    expect(await submit(A, 1, STOPPED, '203.0.113.1')).toBe(202)
    // one visitor, many strangers
    for (let n = 100; n < 112; n++) statuses.push(await submit(A, n, `one${n}@else.example.invalid`, '203.0.113.2'))
    // many visitors
    for (let n = 200; n < 260; n++) await submit(A, n, `many${n}@else.example.invalid`, `198.51.100.${n - 199}`)
    await settle()
  }, 180_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    await tdb?.close()
  })

  it('sends nothing to an address on the do-not-send list, and still stores the request', async () => {
    expect(toAddress(STOPPED)).toEqual([])
    expect(await rows('SELECT 1 AS n FROM data_subject_request WHERE requester_email = $1', [STOPPED])).toHaveLength(1)
  })

  it('limits one visitor like the inquiry form does', () => {
    expect(statuses).toEqual([202, 202, 202, 202, 202, 429, 429, 429, 429, 429, 429, 429])
  })

  it('caps the acknowledgements a merchant sends in a day, keeps every request, and leaves the other merchant alone', async () => {
    acks.push(...strangers().map((m) => m.to))
    expect(acks).toHaveLength(50)
    expect(await rows('SELECT 1 AS n FROM data_subject_request WHERE tenant_id = $1', [A])).toHaveLength(66)
    expect(await submit(B, 900, 'b-buyer@else.example.invalid', '203.0.113.9')).toBe(202)
    await settle()
    expect(toAddress('b-buyer@else.example.invalid')).toHaveLength(1)
  })

  it('mails each owner once an hour, however many requests arrive and however often the job runs', async () => {
    const db = createEntryDb(tdb.appDriver, 'worker')
    await sweepNotifications(db)
    await sweepNotifications(db)
    expect(toAddress(`${OWNER}@t.test`)).toHaveLength(1)
    expect(toAddress(`${OTHER_OWNER}@t.test`)).toHaveLength(1)
  })

  it('pages the list, so every request can be reached and the total is shown', async () => {
    ctx.session = { tenantId: A, userId: OWNER }
    const page = async (n: number) =>
      (await (await list(new Request(`https://admin.neutral-host.test/api/privacy/requests?buyerPage=${n}`))).json()) as {
        buyerRequests: { id: string }[]
        buyerTotal: number
        buyerPageSize: number
      }
    const first = await page(1)
    const second = await page(2)
    expect(first).toMatchObject({ buyerTotal: 66, buyerPageSize: 50 })
    expect(new Set([...first.buyerRequests, ...second.buyerRequests].map((r) => r.id)).size).toBe(66)
  })
})

describe('notices about answers lead to the page that shows them', () => {
  it('links each kind of answer to its page', () => {
    for (const [event, href] of [
      ['ticket.replied', '/settings/tickets'],
      ['privacy.request_answered', '/settings/privacy-dsar'],
      ['wallet.dispute_answered', '/wallet/refund-dispute'],
      ['contact.privacy_answered', '/customers'],
    ] as const) {
      expect(resolveEventRouteAndCategory(event).targetHref).toBe(href)
    }
  })
})
