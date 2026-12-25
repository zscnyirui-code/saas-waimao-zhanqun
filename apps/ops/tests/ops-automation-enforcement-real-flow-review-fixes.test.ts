// Independent acceptance test for the review findings on /automation-control (H6-04, I1-03).
// Rule: when in doubt automation stays stopped. The judge is app_automation_paused_by(), which every automated
// action asks before it runs, not the HTTP answer alone.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Db } from '../../../packages/db/src/client.ts'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { POST as pauseRoute } from '../src/app/api/ops/automation/pause/route'
import { POST as executeRoute } from '../src/app/api/ops/automation/resume/[id]/execute/route'
import { POST as resumeRoute } from '../src/app/api/ops/automation/resume/route'
import { toShortEntityRef } from '../src/app/automation-control/automation-control-model'
import { OPS_SESSION_COOKIE, signOpsSession } from '../src/server/staff-session'

const { dbMock, jar } = vi.hoisted(() => ({ dbMock: vi.fn(), jar: new Map<string, string>() }))
vi.mock('@/server/db', () => ({ getOpsDb: dbMock, hasConfiguredOpsDatabase: () => true }))
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (key: string) => (jar.has(key) ? { name: key, value: jar.get(key) } : undefined) }),
  headers: async () => new Headers(),
}))

const ORIGIN = 'https://ops.example.test'
const SIGNING = 'ops-automation-review-fixes-signing-2026'
const STAFF = 'e8000000-0000-4000-8000-000000000001'
const EMAIL = 'operator@platform.example'
const A = 'a8000000-0000-4000-8000-000000000001'
const B = 'b8000000-0000-4000-8000-000000000002'
const D = 'd8000000-0000-4000-8000-000000000004'
const ref = (tenant: string) => toShortEntityRef(tenant, 'TNT')

let fixture: TestDb
let db: Db
let seq = 0

async function sql<R = Record<string, unknown>>(text: string, params: unknown[] = []): Promise<R[]> {
  return db.asPlatform({ staffId: STAFF, reason: 'acceptance test fixture and re-read' }, async (tx) => (await tx.query<R>(text, params)).rows)
}
async function pausedBy(tenant: string): Promise<string | null> {
  return (await sql<{ by: string | null }>(`SELECT app_automation_paused_by($1::uuid, 'social.post') AS by`, [tenant]))[0]?.by ?? null
}
/** Commands and switches, including which switches are still active. */
async function state(): Promise<unknown> {
  return {
    actions: await sql('SELECT id::text, action_type, status, params FROM staff_action ORDER BY id'),
    tenant: await sql('SELECT id::text, tenant_id::text, resumed_at FROM automation_switch ORDER BY id'),
    platform: await sql('SELECT id::text, scope_type, scope_key, resumed_at FROM platform_automation_switch ORDER BY id'),
  }
}
async function newTenant(): Promise<string> {
  seq += 1
  const rows = await sql<{ id: string }>(
    `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
     VALUES ($1, $1, $1, 'MY', 'lighting', '1.0', 'ACTIVE') RETURNING id::text`,
    [`review-later-${seq}`],
  )
  return rows[0]?.id ?? ''
}

async function send(path: string, handler: (request: Request) => Promise<Response>, body: unknown): Promise<number> {
  const response = await handler(
    new Request(`${ORIGIN}/api/ops/automation/${path}`, {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  )
  return response.status
}
const pause = (body: unknown) => send('pause', pauseRoute, body)
const resume = (body: unknown) => send('resume', resumeRoute, body)

const pauseBody = (tenant: string | null) => {
  seq += 1
  return {
    scope: tenant ? 'TENANT' : 'PLATFORM',
    targetIdentifier: tenant ? ref(tenant) : 'PLATFORM_ALL',
    reason: 'Channel incident under investigation',
    idempotencyKey: `idem-pause-review-${String(seq).padStart(6, '0')}`,
    pausedRemainingSlots: 0,
  }
}
/** The page's resume request; `target` is one tenant or null for the platform scope. */
const resumeBody = (target: string | null, tenants: readonly string[], effectiveAtMs: number) => {
  seq += 1
  return {
    reviewMode: 'DELAYED',
    scope: target ? 'TENANT' : 'PLATFORM',
    targetIdentifier: target ? ref(target) : 'PLATFORM_ALL',
    effectiveAt: new Date(effectiveAtMs).toISOString(),
    reason: 'Channel is stable again',
    idempotencyKey: `idem-resume-review-${String(seq).padStart(6, '0')}`,
    eligibleTenantRefs: tenants.map(ref),
    tenantSlotAllocations: tenants.map((t) => ({ tenantRef: ref(t), remainingActiveSlots: 0 })),
    totalRemainingActiveSlots: 0,
  }
}
/** Wait until the scheduled resume is due, then execute it. */
async function executeWhenDue(body: { readonly idempotencyKey: string; readonly effectiveAt: string }): Promise<number> {
  const id = (await sql<{ id: string }>('SELECT id::text FROM staff_action WHERE idempotency_key = $1', [body.idempotencyKey]))[0]?.id
  if (!id) throw new Error('the scheduled resume was not stored')
  await new Promise((resolve) => setTimeout(resolve, Math.max(0, Date.parse(body.effectiveAt) - Date.now()) + 50))
  const actionRef = toShortEntityRef(id, 'RES')
  return send(`resume/${actionRef}/execute`, (request) => executeRoute(request, { params: Promise.resolve({ id: actionRef }) }), {})
}
const soon = () => Date.now() + 1_500

beforeAll(async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('OPS_SESSION_SECRET', SIGNING)
  fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  db = createEntryDb(fixture.appDriver, 'ops')
  dbMock.mockResolvedValue(db)
  await fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query('INSERT INTO user_account (id, email, display_name, email_verified_at) VALUES ($1, $2, $2, now())', [STAFF, EMAIL])
    await tx.query(`INSERT INTO staff_account (user_id, role) VALUES ($1, 'OPERATIONS')`, [STAFF])
    for (const [id, slug, pack] of [
      [A, 'review-a', 'lighting'],
      [B, 'review-b', 'small_appliance'],
      [D, 'review-d', 'lighting'],
    ] as const) {
      await tx.query(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $2, $2, $2, 'MY', $3, '1.0', 'ACTIVE')`,
        [id, slug, pack],
      )
    }
  })
  const iat = Math.floor(Date.now() / 1000)
  jar.set(OPS_SESSION_COOKIE, await signOpsSession({ staffId: STAFF, email: EMAIL, role: 'OPERATIONS', mfaVerified: true, iat, exp: iat + 3_600 }, SIGNING))
}, 180_000)

beforeEach(async () => {
  await sql('UPDATE platform_automation_switch SET resumed_at = now() WHERE resumed_at IS NULL')
  await sql('UPDATE automation_switch SET resumed_at = now() WHERE resumed_at IS NULL')
})

afterAll(async () => {
  await fixture?.close()
  vi.unstubAllEnvs()
})

describe('1. a pause pressed after a resume was scheduled wins over that resume', () => {
  it('tenant scope', async () => {
    expect(await pause(pauseBody(A))).toBe(200)
    const scheduled = resumeBody(A, [A], soon())
    expect(await resume(scheduled)).toBe(200)
    await pause(pauseBody(A))
    await executeWhenDue(scheduled)
    expect(await pausedBy(A)).toBe('PLATFORM')
  })

  it('platform scope', async () => {
    expect(await pause(pauseBody(null))).toBe(200)
    const scheduled = resumeBody(null, [A, B, D], soon())
    expect(await resume(scheduled)).toBe(200)
    await pause(pauseBody(null))
    await executeWhenDue(scheduled)
    expect([await pausedBy(A), await pausedBy(B), await pausedBy(D)]).toEqual(['PLATFORM', 'PLATFORM', 'PLATFORM'])
    expect(await pausedBy(await newTenant())).toBe('PLATFORM')
  })
})

describe('2. an idempotency key belongs to one scope and target', () => {
  it('pause', async () => {
    const body = pauseBody(A)
    expect(await pause(body)).toBe(200)
    const before = await state()
    expect(await pause({ ...body, targetIdentifier: ref(B) })).toBe(409)
    expect(await pause({ ...body, scope: 'PLATFORM', targetIdentifier: 'PLATFORM_ALL' })).toBe(409)
    expect(await pause(body)).toBe(200)
    expect(await state()).toEqual(before)
    expect([await pausedBy(A), await pausedBy(B)]).toEqual(['PLATFORM', null])
  })

  it('resume', async () => {
    await pause(pauseBody(A))
    await pause(pauseBody(B))
    const body = resumeBody(A, [A], Date.now() + 60_000)
    expect(await resume(body)).toBe(200)
    const before = await state()
    expect(await resume({ ...resumeBody(B, [B], 0), effectiveAt: body.effectiveAt, idempotencyKey: body.idempotencyKey })).toBe(409)
    expect(await resume({ ...resumeBody(null, [A], 0), effectiveAt: body.effectiveAt, idempotencyKey: body.idempotencyKey })).toBe(409)
    expect(await resume(body)).toBe(200)
    expect(await state()).toEqual(before)
  })
})

describe('3. resuming one tenant during a platform pause never lets later tenants run', () => {
  it.each([
    ['tenant scope', A],
    ['platform scope with one tenant chosen', null],
  ] as const)('%s', async (_name, target) => {
    expect(await pause(pauseBody(null))).toBe(200)
    const body = resumeBody(target, [A], soon())
    // Refusing with 409, at scheduling or at execution, is as good as resuming that tenant alone.
    let status = await resume(body)
    const createdBetween = await newTenant()
    if (status === 200) status = await executeWhenDue(body)
    expect([200, 409]).toContain(status)

    expect(await pausedBy(A)).toBe(status === 200 ? null : 'PLATFORM')
    expect([await pausedBy(B), await pausedBy(D)]).toEqual(['PLATFORM', 'PLATFORM'])
    expect(await pausedBy(createdBetween)).toBe('PLATFORM')
    expect(await pausedBy(await newTenant())).toBe('PLATFORM')
  })
})

describe('4. a platform resume does not lift a pause placed on one tenant', () => {
  it('the tenant stays paused, others run, and its own resume still works', async () => {
    expect(await pause(pauseBody(A))).toBe(200)
    expect(await pause(pauseBody(null))).toBe(200)
    const everyone = (await sql<{ id: string }>('SELECT id::text FROM tenant')).map((t) => t.id)
    const platformResume = resumeBody(null, everyone, soon())
    expect(await resume(platformResume)).toBe(200)
    expect(await executeWhenDue(platformResume)).toBe(200)
    expect([await pausedBy(A), await pausedBy(B), await pausedBy(D)]).toEqual(['PLATFORM', null, null])

    const own = resumeBody(A, [A], soon())
    expect(await resume(own)).toBe(200)
    expect(await executeWhenDue(own)).toBe(200)
    expect(await pausedBy(A)).toBeNull()
  })
})
