// D4-02: a member moves their own deal through its stages and closes it as won or lost with the reason.
// Real route handlers, migrations and `admin` database entry; only the signed-in session is supplied.
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const browser = vi.hoisted(() => ({ session: null as null | { tenantId: string; userId: string }, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: browser.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => browser.session }))

import { GET as baselines } from '@/app/api/crm/deals/edit-baselines/route'
import { POST as create } from '@/app/api/crm/deals/route'
import { loadCustomerRows } from '@/app/customers/customer-rows'

const ORIGIN = 'https://admin.neutral-host.test'
type Member = { tenantId: string; userId: string }
type Handler = (request: Request, context: { params: Promise<{ dealId: string }> }) => Promise<Response>

/** A route that does not exist answers 404, exactly as the running app does. */
async function call(method: 'GET' | 'PUT', who: Member | null, dealId: string, body?: unknown, origin = ORIGIN): Promise<Response> {
  browser.session = who
  const source = '../src/app/api/crm/deals/[dealId]/stage/route.ts'
  if (!existsSync(fileURLToPath(new URL(source, import.meta.url)))) return new Response('no such route', { status: 404 })
  const handler = ((await import(/* @vite-ignore */ source)) as Partial<Record<string, Handler>>)[method]
  if (!handler) return new Response('no such method', { status: 405 })
  const init = method === 'GET' ? { method } : { method, headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify(body) }
  return handler(new Request(`${ORIGIN}/api/crm/deals/${dealId}/stage`, init), { params: Promise.resolve({ dealId }) })
}
const read = (who: Member | null, dealId: string) => call('GET', who, dealId)
const move = (who: Member | null, dealId: string, body: unknown, origin?: string) => call('PUT', who, dealId, body, origin)

describe('D4-02 deal stage and closing reason', () => {
  let tdb: TestDb
  let a: Member
  let b: Member
  let viewer: Member
  let colleague: Member
  let contactId = ''

  const rows = <T extends Record<string, unknown>>(sql: string, params: unknown[]) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(sql, params)).rows
    })
  const stored = async (dealId: string) =>
    (
      await rows<{ stage: string; close_reason: string | null; closed: boolean }>(
        'SELECT stage, close_reason, closed_at IS NOT NULL AS closed FROM deal WHERE id = $1',
        [dealId],
      )
    )[0]
  const stageAudits = (dealId: string) =>
    rows<{ actor_id: string }>("SELECT actor_id FROM audit_log WHERE target_id = $1 AND action LIKE 'deal.stage%'", [dealId])
  const newDeal = async (withContact: string | null = null) => {
    browser.session = a
    const res = await create(
      new Request(`${ORIGIN}/api/crm/deals`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ title: 'LED panels', contactId: withContact, followUpOn: null, forecast: null }),
      }),
    )
    expect(res.status).toBe(201)
    return ((await res.json()) as { id: string }).id
  }
  const openIds = async () => {
    browser.session = a
    const res = await baselines(new Request(`${ORIGIN}/api/crm/deals/edit-baselines`))
    return ((await res.json()) as { items: { id: string }[] }).items.map((d) => d.id)
  }

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    tdb = await createTestDb()
    browser.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      const id = async (sql: string, params: unknown[]) => ((await tx.query<{ id: string }>(sql, params)).rows[0] as { id: string }).id
      const tenant = (slug: string) =>
        id(
          `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
           VALUES ($1, $1, $1, 'CN', 'lighting', '1.0', 'ACTIVE') RETURNING id`,
          [slug],
        )
      const member = async (tenantId: string, role: string) => {
        const userId = await id('INSERT INTO user_account (email, display_name) VALUES ($1, $1) RETURNING id', [`${role}-${tenantId}@t.test`.toLowerCase()])
        await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')", [tenantId, userId, role])
        return { tenantId, userId }
      }
      const acme = await tenant('acme')
      a = await member(acme, 'OWNER')
      viewer = await member(acme, 'VIEWER')
      colleague = await member(acme, 'SALES')
      b = await member(await tenant('other'), 'OWNER')
      contactId = await id("INSERT INTO contact (tenant_id, email, name) VALUES ($1, 'buyer@acme.test', 'Buyer') RETURNING id", [acme])
    })
  }, 120_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  it('moves an open deal to the next stage and reads it back', async () => {
    const deal = await newDeal()
    const res = await move(a, deal, { expectedStage: 'NEW', stage: 'QUOTED', closeReason: null })
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ stage: 'QUOTED', changed: true })
    const current = await read(a, deal)
    expect(current.status).toBe(200)
    expect(await current.json()).toMatchObject({ id: deal, stage: 'QUOTED' })
    expect(await openIds()).toContain(deal)
  })

  it('closes a deal as won with its reason: it leaves the open list and the customer counts as won', async () => {
    const deal = await newDeal(contactId)
    const res = await move(a, deal, { expectedStage: 'NEW', stage: 'WON', closeReason: 'Best lead time' })
    expect(res.status).toBe(200)
    expect(await stored(deal)).toEqual({ stage: 'WON', close_reason: 'Best lead time', closed: true })
    expect(await openIds()).not.toContain(deal)
    expect((await loadCustomerRows(a))?.rows.find((c) => c.id === contactId)?.stage).toBe('won')
  })

  it('applies a repeated request once', async () => {
    const deal = await newDeal()
    const lost = { expectedStage: 'NEW', stage: 'LOST', closeReason: 'Price too high' }
    expect(await (await move(a, deal, lost)).json()).toMatchObject({ stage: 'LOST', changed: true })
    const replay = await move(a, deal, lost)
    expect(replay.status).toBe(200)
    expect(await replay.json()).toMatchObject({ stage: 'LOST', changed: false })
    expect(await stored(deal)).toEqual({ stage: 'LOST', close_reason: 'Price too high', closed: true })
    expect(await stageAudits(deal)).toEqual([{ actor_id: a.userId }])
  })

  it('refuses other people, stale edits and invalid input without changing the deal', async () => {
    const deal = await newDeal()
    const won = { expectedStage: 'NEW', stage: 'WON', closeReason: 'Repeat order' }
    const refused = async (res: Response, status: number, code: string) => {
      expect(res.status).toBe(status)
      expect(await res.json()).toMatchObject({ code })
    }
    await refused(await move(null, deal, won), 401, 'unauthenticated')
    await refused(await move(a, deal, won, 'https://elsewhere.test'), 403, 'forbidden')
    await refused(await move(viewer, deal, won), 403, 'forbidden')
    await refused(await move(b, deal, won), 404, 'not_found')
    // Another member of the same workspace does not own this deal.
    await refused(await move(colleague, deal, won), 404, 'not_found')
    await refused(await read(b, deal), 404, 'not_found')
    await refused(await move(a, deal, { ...won, expectedStage: 'QUOTED' }), 409, 'conflict')
    for (const bad of [
      { ...won, stage: 'DONE' },
      { ...won, closeReason: 'x'.repeat(1001) },
      // A reason belongs to a closed deal only.
      { expectedStage: 'NEW', stage: 'QUOTED', closeReason: 'Too early' },
      { stage: 'WON', closeReason: 'No expected stage' },
    ]) {
      await refused(await move(a, deal, bad), 400, 'invalid_input')
    }
    expect(await stored(deal)).toEqual({ stage: 'NEW', close_reason: null, closed: false })
    expect(await stageAudits(deal)).toEqual([])
  })
})
