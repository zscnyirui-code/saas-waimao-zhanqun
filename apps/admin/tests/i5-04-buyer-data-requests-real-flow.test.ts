// I5-04 / I5-01 / C10-06: a buyer's data request made on a merchant site must reach the merchant, who is its controller,
// with the requester's contact and the deadline. Today it is stored but no merchant route returns it.
// Real storefront worker, migrations, `edge` and `admin` database entries and route handler; only the session is supplied.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import { createPlatformBackendRuntime } from '../../../packages/orchestration/src/index.ts'
import { createStorefrontWorker } from '../../storefront-worker/src/index.ts'

const ctx = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session }))

import { POST as create, GET as list } from '@/app/api/privacy/requests/route'

interface BuyerRequest {
  id: string
  kind: string
  status: string
  requesterName: string | null
  requesterEmail: string
  note: string
  createdAt: string
  dueAt: string
}

const DAY = 86_400_000
const ORIGIN = 'https://admin.neutral-host.test'
const uid = (n: number) => `a1510000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [A, B, OWNER, EDITOR, VIEWER, OTHER_OWNER, STAFF] = [1, 2, 11, 12, 13, 14, 21].map(uid) as [string, string, string, string, string, string, string]
const BUYER = 'hannah@buyer.example.invalid'
const OTHER_BUYER = 'omar@buyer.example.invalid'

describe('I5-04 buyer data requests in the merchant admin', () => {
  let tdb: TestDb
  let submit: (tenantId: string, body: Record<string, unknown>) => Promise<number>

  const asPlatform = <T>(sql: string, params: unknown[]) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T & Record<string, unknown>>(sql, params)).rows
    })
  const read = async (userId: string, tenantId = A) => {
    ctx.session = { tenantId, userId }
    const res = await list()
    expect(res.status).toBe(200)
    return (await res.json()) as { requests: { note: string }[]; buyerRequests?: BuyerRequest[] }
  }

  beforeAll(async () => {
    vi.stubEnv('APP_PROFILE', 'local')
    tdb = await createTestDb()
    ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    for (const [id, slug] of [
      [A, 'dsr-a'],
      [B, 'dsr-b'],
    ]) {
      await asPlatform(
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
      await asPlatform('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $2)', [id, `${id}@t.test`])
      if (tenant) await asPlatform("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')", [tenant, id, role])
    }

    const runtime = createPlatformBackendRuntime()
    const hosts = new Map<string, string>()
    for (const [tenantId, slug] of [
      [A, 'dsr-a'],
      [B, 'dsr-b'],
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
  }, 120_000)

  // each test starts from the same two stored requests; the buyer's form is sent twice
  beforeEach(async () => {
    await asPlatform('DELETE FROM data_subject_request', [])
    const erase = {
      requestType: 'ERASURE',
      requesterName: 'Hannah Koch',
      requesterEmail: BUYER,
      details: 'Please erase my enquiry.',
      idempotencyKey: 'buyer-dsr-key-0001',
    }
    expect(await submit(A, erase)).toBe(202)
    expect(await submit(A, erase)).toBe(202)
    expect(await submit(B, { requestType: 'ACCESS', requesterEmail: OTHER_BUYER, idempotencyKey: 'buyer-dsr-key-0001' })).toBe(202)
  })

  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  it('shows the owner who asked, for what, and a deadline 30 days after receipt; a repeated submit counts once', async () => {
    const seen = await read(OWNER)
    expect(seen.buyerRequests).toHaveLength(1)
    const [item] = seen.buyerRequests as [BuyerRequest]
    expect(item).toMatchObject({
      kind: 'erasure',
      status: 'RECEIVED',
      requesterName: 'Hannah Koch',
      requesterEmail: BUYER,
      note: 'Please erase my enquiry.',
    })
    expect(Date.parse(item.dueAt) - Date.parse(item.createdAt)).toBe(30 * DAY)
  })

  it('keeps each workspace to its own buyers', async () => {
    const other = await read(OTHER_OWNER, B)
    expect(other.buyerRequests).toMatchObject([{ kind: 'lookup', requesterEmail: OTHER_BUYER }])
    expect(JSON.stringify(other)).not.toContain(BUYER)
    expect(JSON.stringify(await read(OWNER))).not.toContain(OTHER_BUYER)
  })

  it('follows the inquiry permission: an editor gets no buyer request, a viewer sees it without the contact', async () => {
    expect((await read(OWNER)).buyerRequests).toHaveLength(1)
    const editor = await read(EDITOR)
    expect(editor.buyerRequests ?? []).toEqual([])
    expect(JSON.stringify(editor)).not.toContain(BUYER)
    const viewer = await read(VIEWER)
    expect(viewer.buyerRequests).toMatchObject([{ kind: 'erasure' }])
    expect(JSON.stringify(viewer)).not.toContain(BUYER)
    expect(JSON.stringify(viewer)).not.toContain('Hannah')
  })

  it('shows the deadline and status platform staff recorded, not a recalculated one', async () => {
    const [row] = await asPlatform<{ due_at: Date }>(
      `UPDATE data_subject_request SET status = 'FORWARDED', handled_by = $1, due_at = received_at + interval '10 days'
        WHERE tenant_id = $2 RETURNING due_at`,
      [STAFF, A],
    )
    expect((await read(OWNER)).buyerRequests).toMatchObject([{ status: 'FORWARDED', dueAt: new Date(row?.due_at as Date).toISOString() }])
  })

  it("does not mix buyer requests into the member's own list", async () => {
    ctx.session = { tenantId: A, userId: OWNER }
    const made = await create(
      new Request(`${ORIGIN}/api/privacy/requests`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ kind: 'lookup', note: 'my own data' }),
      }),
    )
    expect(made.status).toBe(201)
    const seen = await read(OWNER)
    expect(seen.requests.map((r) => r.note)).toEqual(['my own data'])
    expect(seen.buyerRequests?.map((r) => r.requesterEmail)).toEqual([BUYER])
  })
})
