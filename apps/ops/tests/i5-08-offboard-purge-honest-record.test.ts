// I5-08 and common rules 5.5: 90 days after closing, all data of a merchant is deleted and a deletion record is kept as proof.
// The purge only removes edge_route rows and calls no storage, CDN, social or mail system, yet reports every subsystem as
// deleted and stores a SUCCEEDED record. Neither may be claimed while the merchant's data is still there.
// Real route handlers, migrations and `ops` database entry; only the cookie jar is supplied. No network call is allowed.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { POST as postPurge } from '../src/app/api/ops/tenant-offboard/[workflowId]/purge/route'
import { GET } from '../src/app/api/ops/tenant-offboard/route'
import { OPS_SESSION_COOKIE, signOpsSession } from '../src/server/staff-session'

const { getOpsDbMock, jar } = vi.hoisted(() => ({ getOpsDbMock: vi.fn(), jar: new Map<string, string>() }))
vi.mock('@/server/db', () => ({ getOpsDb: getOpsDbMock, hasConfiguredOpsDatabase: () => true }))
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (name: string) => (jar.has(name) ? { name, value: jar.get(name) } : undefined) }),
}))

const SECRET = 'ops-offboard-honest-test-signing-secret'
const ORIGIN = 'https://ops.example.test'
const uid = (n: number) => `e1510000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [ADMIN, CLOSED, ACTIVE] = [uid(1), uid(11), uid(12)] as [string, string, string]
type Purged = { receiptRef: string; overallStatus: string; subsystems: { key: string; status: string }[]; deduplicated: boolean }

describe('I5-08 purge of a closed merchant', () => {
  let tdb: TestDb
  const network = vi.fn(() => Promise.reject(new Error('no network in this test')))
  const rows = <T>(sql: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T & Record<string, unknown>>(sql, params)).rows
    })
  const count = async (sql: string, params: unknown[]) => (await rows<{ n: number }>(sql, params))[0]?.n
  const contacts = (tenantId: string) => count('SELECT count(*)::int AS n FROM contact WHERE tenant_id = $1', [tenantId])
  const purge = async (): Promise<Purged> => {
    const res = await postPurge(
      new Request(`${ORIGIN}/api/ops/tenant-offboard/${CLOSED}/purge`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: ORIGIN },
        body: JSON.stringify({
          mode: 'INITIAL_PURGE',
          targetSubsystems: ['database', 'object_storage', 'cdn_cache', 'social_grants', 'mail_queue'],
          ticketRef: 'OPS-2026-9100',
          reason: 'Ninety days have passed since closing',
          otpCode: '654321',
          idempotencyKey: 'idem-honest-purge-01',
        }),
      }),
      { params: Promise.resolve({ workflowId: CLOSED }) },
    )
    expect(res.status).toBe(200)
    return (await res.json()) as Purged
  }

  beforeAll(async () => {
    vi.stubEnv('OPS_SESSION_SECRET', SECRET)
    vi.stubEnv('APP_PROFILE', 'local')
    // CDN configured: today this alone turns the result into "completed"
    vi.stubEnv('CLOUDFLARE_ZONE_ID', 'test-zone')
    vi.stubEnv('CLOUDFLARE_API_TOKEN', 'test-placeholder')
    vi.stubGlobal('fetch', network)
    tdb = await createTestDb()
    getOpsDbMock.mockResolvedValue(createEntryDb(tdb.appDriver, 'ops'))
    await rows(`INSERT INTO user_account (id, email, display_name) VALUES ($1, 'admin@purge.test', 'Admin')`, [ADMIN])
    await rows(`INSERT INTO staff_account (user_id, role) VALUES ($1, 'PLATFORM_ADMIN')`, [ADMIN])
    for (const [id, slug, status] of [
      [CLOSED, 'purge-closed', 'CLOSED'],
      [ACTIVE, 'purge-active', 'ACTIVE'],
    ]) {
      await rows(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status, updated_at)
         VALUES ($1, $2, $2, $2, 'MY', 'lighting', '1.0', $3, now() - interval '120 days')`,
        [id, slug, status],
      )
      await rows(`INSERT INTO contact (tenant_id, name, email) VALUES ($1, 'Buyer', 'buyer@purge.example.invalid')`, [id])
    }
    const now = Math.floor(Date.now() / 1000)
    jar.set(
      OPS_SESSION_COOKIE,
      await signOpsSession({ staffId: ADMIN, email: 'admin@purge.test', role: 'OPS_SUPER_ADMIN', mfaVerified: true, iat: now, exp: now + 3600 }, SECRET),
    )
  }, 120_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    await tdb?.close()
  })

  it('claims no subsystem as deleted, and no completed purge, while the data is still there', async () => {
    const result = await purge()
    const claimed = result.subsystems.filter((s) => s.status === 'succeeded').map((s) => s.key)
    // nothing was sent to any outside system, so none of these can have been cleaned
    expect(network).not.toHaveBeenCalled()
    for (const key of ['object_storage', 'cdn_cache', 'social_grants', 'mail_queue']) expect(claimed).not.toContain(key)
    if ((await contacts(CLOSED)) !== 0) expect(claimed).not.toContain('database')
    expect(result.overallStatus).not.toBe('completed')
  })

  it('stores a record that is not a proof of deletion, once, and answers a replay with the same statuses', async () => {
    const [first, again] = [await purge(), await purge()]
    expect(again).toMatchObject({ receiptRef: first.receiptRef, overallStatus: first.overallStatus, deduplicated: true })
    expect(again.subsystems.filter((s) => s.status === 'succeeded').map((s) => s.key)).not.toContain('object_storage')
    const stored = await rows<{ outcome: string; error: string | null }>('SELECT outcome, error FROM deletion_record WHERE tenant_id = $1', [CLOSED])
    expect(stored).toHaveLength(1)
    expect(stored[0]?.outcome).not.toBe('SUCCEEDED')
    expect(stored[0]?.error).toBeTruthy()
  })

  it('gives staff no completion receipt when the page is loaded again', async () => {
    await purge()
    const snapshot = (await (await GET(new Request(`${ORIGIN}/api/ops/tenant-offboard`))).json()) as {
      workflows: { workflowId: string; completionReceipt?: unknown; subsystems?: { key: string; status: string }[] }[]
    }
    const mine = snapshot.workflows.find((w) => w.workflowId === CLOSED)
    expect(mine).toBeDefined()
    expect(mine?.completionReceipt).toBeUndefined()
    expect(mine?.subsystems?.find((s) => s.key === 'object_storage')?.status).not.toBe('succeeded')
  })

  it('leaves every other merchant alone', async () => {
    await purge()
    expect(await contacts(ACTIVE)).toBe(1)
    expect(await count('SELECT count(*)::int AS n FROM deletion_record WHERE tenant_id = $1', [ACTIVE])).toBe(0)
  })
})
