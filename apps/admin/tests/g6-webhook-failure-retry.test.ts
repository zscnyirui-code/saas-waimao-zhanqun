import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { POST as postGrowth } from '@/app/api/r3r4/growth/route'
import { loadG6OpenApiWorkspace } from '@/server/r3r4-growth-store'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const mocks = vi.hoisted(() => ({ getDb: vi.fn(), session: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: mocks.getDb }))
vi.mock('@/server/session', () => ({ currentSession: mocks.session }))

const ORIGIN = 'http://admin.test'
const received: { headers: Record<string, string>; body: string }[] = []
let answer = 200
let tdb: TestDb
let a: { tenantId: string; userId: string }
let b: { tenantId: string; userId: string }

async function sql(text: string, params: unknown[] = []) {
  return (
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return tx.query<Record<string, unknown>>(text, params)
    })
  ).rows
}

beforeAll(async () => {
  process.env.FIELD_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64') // webhook signing secrets are stored encrypted
  tdb = await createTestDb()
  mocks.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init: RequestInit) => {
      received.push({ headers: init.headers as Record<string, string>, body: String(init.body) })
      return new Response(answer === 200 ? 'ok' : 'boom', { status: answer })
    }),
  )
  async function seed(label: string) {
    const [t] = await sql(
      "INSERT INTO tenant (slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES ($1,$1,$1,'SG','lighting','1.0','ACTIVE') RETURNING id::text AS id",
      [`g6-hook-${label}`],
    )
    const [u] = await sql('INSERT INTO user_account (email,display_name) VALUES ($1,$1) RETURNING id::text AS id', [`g6-hook-${label}@example.test`])
    const session = { tenantId: String(t?.id), userId: String(u?.id) }
    await sql("INSERT INTO membership (tenant_id,user_id,role,status) VALUES ($1::uuid,$2::uuid,'OWNER','ACTIVE')", [session.tenantId, session.userId])
    return session
  }
  a = await seed('a')
  b = await seed('b')
}, 120_000)

afterAll(async () => {
  vi.unstubAllGlobals()
  await tdb?.close()
})

async function post(session: typeof a, fields: Record<string, string>) {
  mocks.session.mockResolvedValue(session)
  const form = new FormData()
  for (const [k, v] of Object.entries(fields)) form.set(k, v)
  return postGrowth(new Request(`${ORIGIN}/api/r3r4/growth`, { method: 'POST', headers: { accept: 'application/json', origin: ORIGIN }, body: form }))
}

it('shows a failing endpoint as failing and redelivers the same event on retry, only for its own tenant', async () => {
  const created = await post(a, { action: 'create_webhook', targetUrl: 'https://erp.example.com/hook', subscribedEvents: 'inquiry.created' })
  const { webhookId } = (await created.json()) as { webhookId: string }
  expect((await post(a, { action: 'enqueue_webhook_event', eventType: 'inquiry.created', eventSummary: 'order 42' })).status).toBe(200)
  answer = 500
  await post(a, { action: 'enqueue_webhook_event', eventType: 'inquiry.created', eventSummary: 'order 43' })

  let workspace = await loadG6OpenApiWorkspace(a as never)
  expect(workspace.webhooks[0]).toMatchObject({ id: webhookId, latestDeliveryStatus: 'FAILED', latestDeliveryHttpStatus: 500 })
  const failed = workspace.deliveries.find((d) => d.deliveryStatus === 'FAILED')
  expect(failed?.payloadSummary).toBe('order 43')

  answer = 200
  expect((await post(b, { action: 'retry_webhook_delivery', deliveryId: String(failed?.id) })).status).toBe(404)
  const before = received.length
  const retried = await post(a, { action: 'retry_webhook_delivery', deliveryId: String(failed?.id) })
  expect(retried.status).toBe(200)
  expect(received).toHaveLength(before + 1)
  expect(JSON.parse(received.at(-1)?.body ?? '{}').data).toEqual(JSON.parse(received[1]?.body ?? '{}').data)
  expect(received.at(-1)?.headers['X-Webhook-Signature']).toMatch(/^sha256=[0-9a-f]{64}$/)

  workspace = await loadG6OpenApiWorkspace(a as never)
  expect(workspace.webhooks[0]).toMatchObject({ latestDeliveryStatus: 'DELIVERED', latestDeliveryHttpStatus: 200 })
  expect(workspace.deliveries).toHaveLength(3)
}, 60_000)
