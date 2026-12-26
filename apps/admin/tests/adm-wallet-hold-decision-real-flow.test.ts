// The overage decisions of /wallet/refund-dispute on real migrations: the body the page sends, who may send it, and a
// running model call that must not be stopped.
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { POST as decide } from '../src/app/api/wallet/holds/[holdId]/decision/route'
import { GET as loadDisputePage } from '../src/app/api/wallet/refund-dispute/route'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession, requireSession: currentSession }))
vi.mock('@/server/db', () => ({ getDb }))
vi.mock('@/server/demo-workspace-guard', () => ({ isUnprovisionedLocalDemoSession: async () => false }))

const uid = (n: number) => `a5180000-0000-4000-8000-${String(n).padStart(12, '0')}`
const TENANT_A = uid(1)
const TENANT_B = uid(2)
const STAFF = uid(91)
const PEOPLE = { OWNER: uid(11), FINANCE: uid(12), ADMIN: uid(13), SALES: uid(14) } as const
const OTHER_OWNER = uid(21)
const ORIGIN = 'https://merchant.example.test'

describe('wallet hold approve and stop', () => {
  let fx: TestDb
  let db: Db
  const sql = <R = Record<string, unknown>>(text: string, values: unknown[] = []) =>
    fx.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<R>(text, values)).rows
    })
  const hold = async (task: string, age: string, key: string) =>
    (
      await sql<{ id: string }>(
        `INSERT INTO hold (tenant_id, currency, amount_micros, task_key, idempotency_key, created_at)
         VALUES ($1::uuid, 'USD', 1000000, $2, $3, now() - $4::interval) RETURNING id::text AS id`,
        [TENANT_A, task, key, age],
      )
    )[0]?.id ?? ''
  const row = async (id: string) =>
    (await sql<{ status: string; ceiling: string }>('SELECT status, ceiling_micros::text AS ceiling FROM hold WHERE id = $1::uuid', [id]))[0]
  const held = async () => Number((await sql<{ h: string }>('SELECT held_micros::text AS h FROM balance_gate WHERE tenant_id = $1::uuid', [TENANT_A]))[0]?.h)
  const send = async (userId: string, holdId: string, body: unknown, tenantId = TENANT_A) => {
    currentSession.mockResolvedValue({ tenantId, userId })
    // the page addresses a hold by the short reference the GET route gave it
    const compact = holdId.replaceAll('-', '').toUpperCase()
    const ref = `HLD-${compact.slice(0, 4)}${compact.slice(-4)}`
    const res = await decide(
      new Request(`${ORIGIN}/api/wallet/holds/${ref}/decision`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
      { params: Promise.resolve({ holdId: ref }) },
    )
    return { status: res.status, body: (await res.json()) as { code?: string; receiptRef?: string; actedAt?: string } }
  }
  const stop = { action: 'REJECT_RELEASE_HOLD' }

  beforeAll(async () => {
    fx = await createTestDb({ files: loadMigrations() })
    db = createEntryDb(fx.appDriver, 'admin')
    getDb.mockResolvedValue(db)
    await sql("INSERT INTO user_account (id, email, display_name) VALUES ($1::uuid, 'staff@x.test', 'staff')", [STAFF])
    await sql("INSERT INTO staff_account (user_id, role) VALUES ($1::uuid, 'PLATFORM_ADMIN')", [STAFF])
    for (const [tenantId, slug] of [
      [TENANT_A, 'hold-alpha'],
      [TENANT_B, 'hold-bravo'],
    ]) {
      await sql(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1::uuid, $2, $2, $2, 'MY', 'lighting', '1.0', 'ACTIVE')`,
        [tenantId, slug],
      )
      await sql("INSERT INTO wallet (tenant_id, currency) VALUES ($1::uuid, 'USD')", [tenantId])
      await sql(
        "INSERT INTO credit_grant (tenant_id, currency, amount_micros, reason, granted_by, idempotency_key) VALUES ($1::uuid, 'USD', 50000000, 'credit', $2::uuid, $3)",
        [tenantId, STAFF, `grant-${slug}`],
      )
    }
    for (const [role, userId, tenantId] of [...Object.entries(PEOPLE).map(([role, id]) => [role, id, TENANT_A]), ['OWNER', OTHER_OWNER, TENANT_B]]) {
      await sql('INSERT INTO user_account (id, email, display_name) VALUES ($1::uuid, $2, $2)', [userId, `${userId}@x.test`])
      await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1::uuid, $2::uuid, $3, 'ACTIVE')", [tenantId, userId, role])
    }
  }, 120_000)

  afterAll(async () => {
    await fx?.close()
  })

  it('stops an abandoned model hold with the body the page sends and frees its credits', async () => {
    const id = await hold('site.patch', '1 hour', 'old-1')
    const before = await held()
    expect((await send(PEOPLE.OWNER, id, stop)).status).toBe(200)
    expect((await row(id))?.status).toBe('RELEASED')
    expect(await held()).toBe(before - 1_000_000)
  })

  it('refuses to stop a model call that may still be running', async () => {
    const id = await hold('site.patch', '1 minute', 'run-1')
    const before = await held()
    for (const body of [stop, { decision: 'stop' }]) {
      const res = await send(PEOPLE.OWNER, id, body)
      expect(res).toMatchObject({ status: 409, body: { code: 'hold_running' } })
    }
    expect((await row(id))?.status).toBe('ACTIVE')
    expect(await held()).toBe(before)
  })

  it('records an approval that the page still shows after a reload', async () => {
    const id = await hold('social.publish', '1 minute', 'social-1')
    expect((await send(PEOPLE.FINANCE, id, { action: 'AUTHORIZE_OVERAGE', authorizedCapMinor: '200' })).status).toBe(200)
    expect(await row(id)).toEqual({ status: 'ACTIVE', ceiling: '2000000' })
    currentSession.mockResolvedValue({ tenantId: TENANT_A, userId: PEOPLE.OWNER })
    const page = (await (await loadDisputePage()).json()) as { overageHolds: { id: string; status: string; authorizedCeilingMinor: string | null }[] }
    const compact = id.replaceAll('-', '').toUpperCase()
    expect(page.overageHolds.find((h) => h.id === `HLD-${compact.slice(0, 4)}${compact.slice(-4)}`)).toMatchObject({
      status: 'AUTHORIZED',
      authorizedCeilingMinor: '200',
    })
  })

  it('lets only the owner and finance decide, and only in their own workspace', async () => {
    const id = await hold('social.publish', '1 hour', 'social-2')
    for (const userId of [PEOPLE.ADMIN, PEOPLE.SALES]) expect((await send(userId, id, stop)).status).toBe(403)
    expect((await send(OTHER_OWNER, id, stop, TENANT_B)).status).toBe(404)
    expect((await row(id))?.status).toBe('ACTIVE')
    expect((await send(PEOPLE.FINANCE, id, stop)).status).toBe(200)
  })

  const ref = (id: string) => {
    const compact = id.replaceAll('-', '').toUpperCase()
    return `HLD-${compact.slice(0, 4)}${compact.slice(-4)}`
  }
  const listed = async () => {
    currentSession.mockResolvedValue({ tenantId: TENANT_A, userId: PEOPLE.OWNER })
    return ((await (await loadDisputePage()).json()) as { overageHolds: { id: string }[] }).overageHolds.map((h) => h.id)
  }

  it('lists neither a running model call nor a finished one as something to decide', async () => {
    const running = await hold('site.patch', '1 minute', 'run-2')
    const finished = await hold('site.patch', '1 hour', 'done-1')
    await sql("UPDATE hold SET status = 'RELEASED' WHERE id = $1::uuid", [finished])
    const abandoned = await hold('site.patch', '1 hour', 'old-2')
    const ids = await listed()
    expect(ids).not.toContain(ref(running))
    expect(ids).not.toContain(ref(finished))
    expect(ids).toContain(ref(abandoned))
    // once someone decides it, it stays listed with its outcome
    expect((await send(PEOPLE.OWNER, abandoned, stop)).status).toBe(200)
    expect(await listed()).toContain(ref(abandoned))
  })

  it('answers a decision with the receipt it recorded', async () => {
    const id = await hold('social.publish', '1 hour', 'social-3')
    const res = await send(PEOPLE.OWNER, id, stop)
    const logged = await sql<{ id: string }>("SELECT id::text AS id FROM audit_log WHERE target_id = $1::uuid AND action = 'wallet.hold_released'", [id])
    const receipt = (logged[0]?.id ?? '').replaceAll('-', '').toUpperCase()
    expect(res.body.receiptRef).toBe(`RCP-${receipt.slice(0, 4)}${receipt.slice(-4)}`)
    expect(Number.isNaN(Date.parse(res.body.actedAt ?? ''))).toBe(false)
  })

  it('refuses a decision sent from another origin and decides nothing', async () => {
    const id = await hold('social.publish', '1 hour', 'social-4')
    currentSession.mockResolvedValue({ tenantId: TENANT_A, userId: PEOPLE.OWNER })
    const res = await decide(
      new Request(`${ORIGIN}/api/wallet/holds/${ref(id)}/decision`, {
        method: 'POST',
        headers: { origin: 'https://elsewhere.example', 'content-type': 'application/json' },
        body: JSON.stringify(stop),
      }),
      { params: Promise.resolve({ holdId: ref(id) }) },
    )
    expect(res.status).toBe(403)
    expect((await row(id))?.status).toBe('ACTIVE')
  })
})
