// Batch 30: a webhook delivery answered with an error is tried again by the minute job, with the same delivery id and
// growing pauses, until the limit; the address and the endpoint are checked again each time.
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { POST as postGrowth } from '@/app/api/r3r4/growth/route'
import { loadG6OpenApiWorkspace } from '@/server/r3r4-growth-store'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import { retryDueWebhookDeliveries, WEBHOOK_MAX_ATTEMPTS } from '../../../packages/db-repositories/src/tenant-webhook-dispatch.ts'

const mocks = vi.hoisted(() => ({ getDb: vi.fn(), session: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: mocks.getDb }))
vi.mock('@/server/session', () => ({ currentSession: mocks.session }))

const received: { headers: Record<string, string>; body: string }[] = []
let answer = 500
let bodyText = 'boom'
let address = '93.184.216.34'
let tdb: TestDb
let worker: ReturnType<typeof createEntryDb>
let session: { tenantId: string; userId: string }

const sql = async (text: string, params: unknown[] = []) =>
  (
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return tx.query<Record<string, unknown>>(text, params)
    })
  ).rows
const send = vi.fn(async (_url: string, init: RequestInit) => {
  received.push({ headers: init.headers as Record<string, string>, body: String(init.body) })
  return new Response(answer === 200 ? 'ok' : bodyText, { status: answer })
})
const run = () => retryDueWebhookDeliveries(worker, { fetchImpl: send as unknown as typeof fetch, lookupImpl: async () => [{ address, family: 4 }] })
const makeDue = () => sql("UPDATE tenant_webhook_delivery SET next_attempt_at = now() - interval '1 second' WHERE next_attempt_at IS NOT NULL")
const post = (fields: Record<string, string>) => {
  mocks.session.mockResolvedValue(session)
  const form = new FormData()
  for (const [k, v] of Object.entries(fields)) form.set(k, v)
  return postGrowth(
    new Request('http://admin.test/api/r3r4/growth', { method: 'POST', headers: { accept: 'application/json', origin: 'http://admin.test' }, body: form }),
  )
}
const deliveries = async () => (await loadG6OpenApiWorkspace(session as never)).deliveries

beforeAll(async () => {
  process.env.FIELD_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64')
  tdb = await createTestDb()
  mocks.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
  worker = createEntryDb(tdb.appDriver, 'worker')
  vi.stubGlobal('fetch', send)
  const [t] = await sql(
    "INSERT INTO tenant (slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES ('b30-hook','b','b','SG','lighting','1.0','ACTIVE') RETURNING id::text AS id",
  )
  const [u] = await sql("INSERT INTO user_account (email,display_name) VALUES ('b30@example.test','b') RETURNING id::text AS id")
  session = { tenantId: String(t?.id), userId: String(u?.id) }
  await sql("INSERT INTO membership (tenant_id,user_id,role,status) VALUES ($1::uuid,$2::uuid,'OWNER','ACTIVE')", [session.tenantId, session.userId])
  await post({ action: 'create_webhook', targetUrl: 'https://erp.example.com/hook', subscribedEvents: 'inquiry.created' })
}, 120_000)
afterAll(async () => {
  vi.unstubAllGlobals()
  await tdb?.close()
})

it('tries a failed delivery again with the same id, checks the address each time and stops at the limit', async () => {
  await post({ action: 'enqueue_webhook_event', eventType: 'inquiry.created', eventSummary: 'order 1' })
  expect(received).toHaveLength(1)
  const id = received[0]?.headers['X-Webhook-Delivery-Id']
  expect(await run()).toEqual({ delivered: 0, failed: 0 })

  await makeDue()
  expect(await run()).toEqual({ delivered: 0, failed: 1 })
  expect(received[1]?.headers['X-Webhook-Delivery-Id']).toBe(id)
  expect(JSON.parse(received[1]?.body ?? '{}')).toMatchObject({ deliveryId: id, data: { summary: 'order 1' } })
  let [d] = await deliveries()
  expect(d).toMatchObject({ deliveryStatus: 'FAILED', attempts: 2 })
  const pause = Date.parse(d?.nextAttemptAt ?? '') - Date.now()
  expect(pause).toBeGreaterThan(4 * 60_000)

  address = '10.0.0.5'
  await makeDue()
  await run()
  expect(received).toHaveLength(2)
  expect((await deliveries())[0]?.responseExcerpt).toContain('ssrf_blocked')
  address = '93.184.216.34'

  for (let i = 0; i < WEBHOOK_MAX_ATTEMPTS; i += 1) {
    await makeDue()
    await run()
  }
  ;[d] = await deliveries()
  expect(d).toMatchObject({ deliveryStatus: 'FAILED', attempts: WEBHOOK_MAX_ATTEMPTS, nextAttemptAt: null })
  expect(received).toHaveLength(WEBHOOK_MAX_ATTEMPTS - 1)

  // by hand afterwards: the receiver still sees the same delivery id
  answer = 200
  expect((await post({ action: 'retry_webhook_delivery', deliveryId: String(d?.id) })).status).toBe(200)
  expect(received.at(-1)?.headers['X-Webhook-Delivery-Id']).toBe(id)
}, 60_000)

it('delivers on a later attempt, and sends nothing to an endpoint switched off since', async () => {
  answer = 500
  await post({ action: 'enqueue_webhook_event', eventType: 'inquiry.created', eventSummary: 'order 2' })
  answer = 200
  await makeDue()
  expect(await run()).toEqual({ delivered: 1, failed: 0 })
  expect((await deliveries())[0]).toMatchObject({ deliveryStatus: 'DELIVERED', attempts: 2, nextAttemptAt: null })

  answer = 500
  await post({ action: 'enqueue_webhook_event', eventType: 'inquiry.created', eventSummary: 'order 3' })
  await sql('UPDATE tenant_webhook_endpoint SET active = false')
  const before = received.length
  await makeDue()
  expect(await run()).toEqual({ delivered: 0, failed: 0 })
  expect(received).toHaveLength(before)
  expect((await deliveries())[0]?.nextAttemptAt).toBeNull()
}, 60_000)

const queue = async (...names: string[]) => {
  await sql('UPDATE tenant_webhook_delivery SET next_attempt_at = NULL')
  await sql('UPDATE tenant_webhook_endpoint SET active = true')
  answer = 500
  for (const name of names) await post({ action: 'enqueue_webhook_event', eventType: 'inquiry.created', eventSummary: name })
  await makeDue()
}
const row = async (name: string) =>
  (
    await sql("SELECT attempts, delivery_status, response_excerpt, next_attempt_at FROM tenant_webhook_delivery WHERE payload->'data'->>'summary' = $1", [name])
  )[0]

it('records an answer that holds a NUL byte, at the first send and at a retry', async () => {
  bodyText = 'a\u0000b'
  await queue('nul')
  expect(await run()).toEqual({ delivered: 0, failed: 1 })
  expect(await row('nul')).toMatchObject({ attempts: 2, response_excerpt: 'ab' })
  bodyText = 'boom'
}, 60_000)

it('counts the attempt and goes on when one result cannot be recorded', async () => {
  await tdb.admin.query(`CREATE FUNCTION b30_refuse() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
    IF NEW.response_excerpt = 'unstorable' THEN RAISE EXCEPTION 'refused'; END IF; RETURN NEW; END $$`)
  await queue('poison', 'innocent')
  await sql("UPDATE tenant_webhook_delivery SET next_attempt_at = now() - interval '1 hour' WHERE payload->'data'->>'summary' = 'poison'")
  await tdb.admin.query('CREATE TRIGGER b30_refuse BEFORE UPDATE ON tenant_webhook_delivery FOR EACH ROW EXECUTE FUNCTION b30_refuse()')
  send.mockImplementationOnce(async () => new Response('unstorable', { status: 500 }))
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  expect(await run()).toEqual({ delivered: 0, failed: 2 })
  log.mockRestore()
  expect(await row('poison')).toMatchObject({ attempts: 2 })
  expect((await row('poison'))?.next_attempt_at).not.toBeNull()
  expect(await row('innocent')).toMatchObject({ attempts: 2, response_excerpt: 'boom' })
  await tdb.admin.query('DROP TRIGGER b30_refuse ON tenant_webhook_delivery')
}, 60_000)

it('takes only a few of one workspace per run, stops at its time budget and does not wait for a hanging DNS lookup', async () => {
  await queue(...['1', '2', '3', '4', '5', '6', '7'].map((n) => `many ${n}`))
  expect(await run()).toEqual({ delivered: 0, failed: 5 })

  await makeDue()
  let now = Date.now()
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => now)
  send.mockImplementation(async () => {
    now += 15_000
    return new Response('boom', { status: 500 })
  })
  expect(await run()).toEqual({ delivered: 0, failed: 2 })
  clock.mockRestore()

  await queue('slow dns')
  const hanging = () => new Promise<never>(() => {})
  expect(await retryDueWebhookDeliveries(worker, { fetchImpl: send as unknown as typeof fetch, lookupImpl: hanging })).toEqual({ delivered: 0, failed: 1 })
  expect((await row('slow dns'))?.response_excerpt).toBe('dns_timeout')
}, 20_000)

it('leaves a delivery alone that was sent again by hand while its retry was on the way', async () => {
  await queue('by hand')
  send.mockImplementationOnce(async () => {
    await sql("UPDATE tenant_webhook_delivery SET next_attempt_at = NULL WHERE payload->'data'->>'summary' = 'by hand'")
    return new Response('boom', { status: 500 })
  })
  await run()
  expect((await row('by hand'))?.next_attempt_at).toBeNull()
}, 60_000)
