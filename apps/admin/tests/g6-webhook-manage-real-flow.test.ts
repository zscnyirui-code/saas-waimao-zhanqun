// G6-03: a merchant's webhook endpoint on real migrations and routes: publish pushes it, a failing receiver is recorded and can be
// retried, the signing secret can be replaced, and the endpoint can be deleted.
import { createHmac, randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { AdminSession } from '@/server/session'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'

const { sessionRef, getDbMock } = vi.hoisted(() => ({
  sessionRef: { current: null as AdminSession | null },
  getDbMock: vi.fn<() => Promise<Db>>(),
}))

vi.mock('@/server/db', () => ({ getDb: getDbMock }))
vi.mock('@/server/session', () => ({
  currentSession: async () => sessionRef.current,
  requireSession: async () => sessionRef.current,
}))

import { POST as growth } from '@/app/api/r3r4/growth/route'
import { POST as publish } from '@/app/api/releases/route'
import { configureStorefrontPublishTarget, resetDefaultStorefrontPublishBundle } from '@/server/editor-publish'

const ORIGIN = 'https://admin.neutral-host.test'

describe('merchant webhook endpoint', () => {
  let fixture: TestDb
  let staticRoot = ''
  const tenantId = randomUUID()
  const otherTenantId = randomUUID()
  const owner: AdminSession = { tenantId, userId: randomUUID() }
  const sales: AdminSession = { tenantId, userId: randomUUID() }
  const outsider: AdminSession = { tenantId: otherTenantId, userId: randomUUID() }
  let webhookId = ''
  let signing = ''
  const send = vi.fn(async (_url: string, _init?: RequestInit) => new Response('ok', { status: 200 }))

  const sql = <T>(text: string, params: unknown[] = []) =>
    fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(text, params)).rows
    })
  const act = async (session: AdminSession, fields: Record<string, string>) => {
    sessionRef.current = session
    const body = new FormData()
    for (const [k, v] of Object.entries(fields)) body.set(k, v)
    const res = await growth(new Request(`${ORIGIN}/api/r3r4/growth`, { method: 'POST', headers: { origin: ORIGIN, accept: 'application/json' }, body }))
    return { status: res.status, body: (res.status < 300 ? await res.json().catch(() => ({})) : {}) as Record<string, unknown> }
  }
  const deliveries = () =>
    sql<{ id: string; event_type: string; delivery_status: string; http_status_code: number | null; response_excerpt: string }>(
      'SELECT id::text AS id, event_type, delivery_status, http_status_code, response_excerpt FROM tenant_webhook_delivery ORDER BY created_at',
    )
  /** The documented recipe, applied to exactly what the receiver got. */
  const verifies = (secret: string) => {
    const init = send.mock.calls.at(-1)?.[1]
    const headers = new Headers(init?.headers)
    const expected = `sha256=${createHmac('sha256', secret)
      .update(`${headers.get('x-webhook-timestamp')}.${String(init?.body)}`)
      .digest('hex')}`
    return headers.get('x-webhook-signature') === expected
  }

  beforeAll(async () => {
    process.env.FIELD_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64') // webhook signing secrets are stored encrypted
    fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: true })
    staticRoot = await mkdtemp(path.join(os.tmpdir(), 'g6-hook-'))
    getDbMock.mockResolvedValue(createEntryDb(fixture.appDriver, 'admin'))
    vi.stubEnv('APP_PROFILE', 'local')
    vi.stubEnv('PLATFORM_SITE_ROOT_DOMAIN', 'residential-agent.com')
    vi.stubEnv('STOREFRONT_STATIC_ROOT', staticRoot)
    vi.stubGlobal('fetch', send)
    configureStorefrontPublishTarget(null)
    resetDefaultStorefrontPublishBundle()
    for (const [id, slug] of [
      [tenantId, 'hook-owner'],
      [otherTenantId, 'hook-other'],
    ]) {
      await sql(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1::uuid, $2, 'Hook Mfg Ltd', '推送测试', 'MY', 'lighting', '1.0', 'ACTIVE')`,
        [id, slug],
      )
    }
    for (const [session, role] of [
      [owner, 'OWNER'],
      [sales, 'SALES'],
      [outsider, 'OWNER'],
    ] as const) {
      await sql('INSERT INTO user_account (id, email, display_name) VALUES ($1::uuid, $2, $2)', [session.userId, `${session.userId}@example.test`])
      await sql(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1::uuid, $2::uuid, $3, 'ACTIVE')`, [session.tenantId, session.userId, role])
    }
    const siteId = randomUUID()
    await sql(`INSERT INTO site (id, tenant_id, default_locale, locales) VALUES ($1::uuid, $2::uuid, 'en', ARRAY['en'])`, [siteId, tenantId])
    await sql(
      `INSERT INTO edge_route (hostname, tenant_id, site_id, release_id, site_status)
       VALUES ('hook-owner.residential-agent.com', $1::uuid, $2::uuid, NULL, 'SUBDOMAIN_ONLY')`,
      [tenantId, siteId],
    )
    const made = await act(owner, { action: 'create_webhook', targetUrl: 'https://hooks.example.com/in' })
    webhookId = String(made.body.webhookId)
    signing = String(made.body.signingSecretOnce)
  }, 180_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    await fixture?.close()
    if (staticRoot) await rm(staticRoot, { recursive: true, force: true })
  }, 60_000)

  it('the release console publish pushes site.published, signed per the recipe', async () => {
    sessionRef.current = owner
    const res = await publish(
      new Request(`${ORIGIN}/api/releases`, { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: '{"locale":"en"}' }),
    )
    expect(res.status).toBe(200)
    await vi.waitFor(async () => expect(await deliveries()).toMatchObject([{ event_type: 'site.published', delivery_status: 'DELIVERED' }]), 15_000)
    expect(verifies(signing)).toBe(true)
  }, 120_000)

  it('a 500 and a timeout are recorded as failed, and a failed delivery can be retried', async () => {
    send.mockResolvedValueOnce(new Response('boom', { status: 500 }))
    await act(owner, { action: 'test_webhook', webhookId })
    send.mockRejectedValueOnce(new DOMException('The operation was aborted due to timeout', 'TimeoutError'))
    await act(owner, { action: 'test_webhook', webhookId })
    const [, serverError, timedOut] = await deliveries()
    expect(serverError).toMatchObject({ delivery_status: 'FAILED', http_status_code: 500, response_excerpt: 'boom' })
    expect(timedOut).toMatchObject({ delivery_status: 'FAILED', http_status_code: null })
    expect(timedOut?.response_excerpt).toContain('timeout')

    expect((await act(owner, { action: 'retry_webhook_delivery', deliveryId: String(serverError?.id) })).status).toBeLessThan(400)
    expect((await deliveries()).at(-1)).toMatchObject({ delivery_status: 'DELIVERED' })
  })

  it('a new signing secret replaces the old one; only this workspace owners and admins can do it', async () => {
    expect((await act(sales, { action: 'rotate_webhook_secret', webhookId })).status).toBe(403)
    expect((await act(outsider, { action: 'rotate_webhook_secret', webhookId })).status).toBe(404)
    const rotated = await act(owner, { action: 'rotate_webhook_secret', webhookId })
    expect(rotated.status).toBe(201)
    const next = String(rotated.body.signingSecretOnce)
    expect(next).not.toBe(signing)
    await act(owner, { action: 'test_webhook', webhookId })
    expect(verifies(next)).toBe(true)
    expect(verifies(signing)).toBe(false)
  })

  it('deleting removes the endpoint and its delivery rows; others cannot', async () => {
    expect((await act(sales, { action: 'delete_webhook', webhookId })).status).toBe(403)
    expect((await act(outsider, { action: 'delete_webhook', webhookId })).status).toBe(404)
    expect((await act(owner, { action: 'delete_webhook', webhookId })).status).toBeLessThan(400)
    expect(await sql('SELECT id FROM tenant_webhook_endpoint')).toEqual([])
    expect(await deliveries()).toEqual([])
  })
})
