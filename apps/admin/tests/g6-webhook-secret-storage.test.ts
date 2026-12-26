// G6-02/G6-03: the webhook signing secret is ciphertext in the database and is opened only to sign a delivery; rows
// written before that keep working; replacing or deleting an endpoint is audited; the new secret is shown once.
// Real route handlers and a real PGlite database with every migration.
import { createHmac, randomBytes } from 'node:crypto'
import type { Db } from '@platform/db'
import { NextRequest } from 'next/server'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const mocks = vi.hoisted(() => ({ session: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession: mocks.session, requireSession: mocks.session }))
vi.mock('@/server/db', () => ({ getDb: mocks.getDb }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }) }))
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: { children: unknown }) => children }))

import { POST as postGrowth } from '@/app/api/r3r4/growth/route'
import DataApiPage from '@/app/settings/data-api/page'
import { proxy } from '@/proxy'
import { ONE_TIME_WEBHOOK_RECEIPT_COOKIE } from '@/server/tenant-webhooks'

const ORIGIN = 'https://admin.residential-agent.com'
const KEY = randomBytes(32).toString('base64')

interface Actor {
  tenantId: string
  userId: string
}

describe('G6 webhook signing secret', () => {
  let tdb: TestDb
  let db: Db
  let owner: Actor
  let editor: Actor
  let other: Actor
  const sent: { headers: Headers; rawBody: string }[] = []
  const previousKey = process.env.FIELD_ENCRYPTION_KEY

  async function sql<T>(text: string, params: readonly unknown[] = []): Promise<T[]> {
    return tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T & Record<string, unknown>>(text, [...params])).rows
    })
  }
  const one = async (text: string, params: readonly unknown[] = []) => String((await sql<{ v: string }>(text, params))[0]?.v)

  async function member(tenantId: string, role: string, mail: string): Promise<Actor> {
    const userId = await one('INSERT INTO user_account (email, display_name) VALUES ($1, $1) RETURNING id::text AS v', [mail])
    await sql(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1::uuid, $2::uuid, $3, 'ACTIVE')`, [tenantId, userId, role])
    return { tenantId, userId }
  }
  const tenant = (slug: string) =>
    one(
      `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, $1, $1, 'CN', 'lighting', '1.0', 'ACTIVE') RETURNING id::text AS v`,
      [slug],
    )

  async function post(who: Actor, fields: Record<string, string>) {
    mocks.session.mockResolvedValue(who)
    const res = await postGrowth(
      new Request(`${ORIGIN}/api/r3r4/growth`, {
        method: 'POST',
        headers: { origin: ORIGIN, host: 'admin.residential-agent.com', accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(fields).toString(),
      }),
    )
    const text = await res.text() // delete answers with a redirect and no body
    return { status: res.status, body: (text ? JSON.parse(text) : {}) as Record<string, unknown> }
  }

  const stored = (id: string) => one('SELECT signing_secret_ref AS v FROM tenant_webhook_endpoint WHERE id = $1::uuid', [id])
  const audits = (tenantId: string) =>
    sql<{ action: string; actor_id: string; target_id: string; metadata: unknown }>(
      `SELECT action, actor_id::text AS actor_id, target_id::text AS target_id, metadata FROM audit_log
        WHERE tenant_id = $1::uuid AND target_type = 'tenant_webhook_endpoint' ORDER BY created_at, action`,
      [tenantId],
    )
  /** Sends a test event and checks the signature of what arrived against the given secret */
  async function deliverAndVerify(who: Actor, webhookId: string, secret: string) {
    sent.length = 0
    const res = await post(who, { action: 'test_webhook', webhookId })
    expect(res.status).toBe(200)
    expect(sent).toHaveLength(1)
    const [call] = sent
    const ts = call?.headers.get('x-webhook-timestamp') ?? ''
    expect(call?.headers.get('x-webhook-signature')).toBe(`sha256=${createHmac('sha256', secret).update(`${ts}.${call?.rawBody}`).digest('hex')}`)
  }

  beforeAll(async () => {
    process.env.FIELD_ENCRYPTION_KEY = KEY
    tdb = await createTestDb()
    db = tdb.db
    mocks.getDb.mockResolvedValue(db)
    const tenantA = await tenant('wh-secret-a')
    owner = await member(tenantA, 'OWNER', 'owner-a@example.test')
    editor = await member(tenantA, 'EDITOR', 'editor-a@example.test')
    other = await member(await tenant('wh-secret-b'), 'OWNER', 'owner-b@example.test')
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: unknown, init?: RequestInit) => {
        sent.push({ headers: new Headers(init?.headers), rawBody: String(init?.body) })
        return new Response('ok', { status: 200 })
      }),
    )
  }, 120_000)

  afterAll(async () => {
    vi.unstubAllGlobals()
    if (previousKey === undefined) delete process.env.FIELD_ENCRYPTION_KEY
    else process.env.FIELD_ENCRYPTION_KEY = previousKey
    await tdb.close()
  })

  const create = async (who: Actor) => {
    const res = await post(who, { action: 'create_webhook', targetUrl: 'https://erp.example.com/hooks/path-token', subscribedEvents: 'inquiry.created' })
    expect(res.status).toBe(201)
    return { id: String(res.body.webhookId), secret: String(res.body.signingSecretOnce) }
  }

  it('stores ciphertext and signs with the issued secret, before and after replacing it; both changes are audited', async () => {
    const hook = await create(owner)
    const first = await stored(hook.id)
    expect(first.startsWith('enc:v1:')).toBe(true)
    expect(first).not.toContain(hook.secret)
    await deliverAndVerify(owner, hook.id, hook.secret)

    expect((await post(editor, { action: 'rotate_webhook_secret', webhookId: hook.id })).status).toBe(403)
    expect((await post(other, { action: 'rotate_webhook_secret', webhookId: hook.id })).status).toBe(404)
    expect(await stored(hook.id)).toBe(first)
    expect(await audits(owner.tenantId)).toHaveLength(0)

    const rotated = await post(owner, { action: 'rotate_webhook_secret', webhookId: hook.id })
    const next = String(rotated.body.signingSecretOnce)
    expect(next).not.toBe(hook.secret)
    expect(await stored(hook.id)).not.toContain(next)
    await deliverAndVerify(owner, hook.id, next)

    expect((await post(other, { action: 'delete_webhook', webhookId: hook.id })).status).toBe(404)
    await post(owner, { action: 'delete_webhook', webhookId: hook.id })
    const rows = await audits(owner.tenantId)
    expect(rows.map((r) => r.action)).toEqual(['webhook.secret_rotated', 'webhook.deleted'])
    for (const row of rows) expect(row).toMatchObject({ actor_id: owner.userId, target_id: hook.id, metadata: { host: 'erp.example.com' } })
    expect(JSON.stringify(rows)).not.toContain('tphook_')
    expect(await audits(other.tenantId)).toHaveLength(0)
  })

  it('keeps a row stored before encryption working', async () => {
    const id = await one(
      `INSERT INTO tenant_webhook_endpoint (tenant_id, target_url, subscribed_events, signing_secret_ref)
       VALUES ($1::uuid, 'https://old.example.com/hook', ARRAY['inquiry.created'], 'tphook_legacyplaintext') RETURNING id::text AS v`,
      [owner.tenantId],
    )
    await deliverAndVerify(owner, id, 'tphook_legacyplaintext')
  })

  it('without the key sends nothing for a sealed row, says why, and issues no new secret', async () => {
    const hook = await create(other)
    const before = await stored(hook.id)
    delete process.env.FIELD_ENCRYPTION_KEY
    try {
      sent.length = 0
      const res = await post(other, { action: 'test_webhook', webhookId: hook.id })
      expect(res.body.outcomes).toMatchObject([{ deliveryStatus: 'FAILED', responseExcerpt: 'signing_secret_unavailable', signatureHeader: '' }])
      expect(sent).toHaveLength(0)
      const refused: Record<string, string>[] = [
        { action: 'rotate_webhook_secret', webhookId: hook.id },
        { action: 'create_webhook', targetUrl: 'https://erp.example.com/second' },
        { action: 'dry_run_webhook_signature', webhookId: hook.id },
      ]
      for (const fields of refused) {
        expect(await post(other, fields)).toMatchObject({ status: 503, body: { code: 'webhook_secret_key_unavailable' } })
      }
      expect(await stored(hook.id)).toBe(before)
      expect(await one('SELECT count(*)::text AS v FROM tenant_webhook_endpoint WHERE tenant_id = $1::uuid', [other.tenantId])).toBe('1')
      expect(await audits(other.tenantId)).toHaveLength(0)
      // Deleting needs no key
      expect((await post(other, { action: 'delete_webhook', webhookId: hook.id })).status).toBeLessThan(400)
      expect((await audits(other.tenantId)).map((r) => r.action)).toEqual(['webhook.deleted'])
    } finally {
      process.env.FIELD_ENCRYPTION_KEY = KEY
    }
  })

  it('audits issuing and revoking an API key; a refused attempt and the key itself are not recorded', async () => {
    const issued = await post(owner, { action: 'create_api_key', keyLabel: 'ERP sync', scopes: 'products:read' })
    expect(issued.status).toBe(201)
    const keyId = String(issued.body.keyId)
    expect((await post(editor, { action: 'revoke_api_key', keyId })).status).toBe(403)
    expect((await post(other, { action: 'revoke_api_key', keyId })).status).toBe(404)
    await post(owner, { action: 'revoke_api_key', keyId })
    await post(owner, { action: 'revoke_api_key', keyId })
    const rows = await sql<{ action: string; actor_id: string; target_id: string; metadata: unknown }>(
      `SELECT action, actor_id::text AS actor_id, target_id::text AS target_id, metadata FROM audit_log
        WHERE tenant_id = $1::uuid AND target_type = 'tenant_open_api_key' ORDER BY created_at, action`,
      [owner.tenantId],
    )
    expect(rows.map((r) => r.action)).toEqual(['open_api_key.created', 'open_api_key.revoked'])
    for (const row of rows) expect(row).toMatchObject({ actor_id: owner.userId, target_id: keyId })
    expect(rows[0]?.metadata).toEqual({ label: 'ERP sync', scopes: ['products:read'] })
    expect(JSON.stringify(rows)).not.toContain(String(issued.body.apiKeyOnce))
  })

  it('gives an editor the lists without any control, and the owner the controls', async () => {
    await create(owner)
    await post(owner, { action: 'create_api_key', keyLabel: 'Shop sync', scopes: 'products:read' })
    const controls = async (who: Actor) => {
      mocks.session.mockResolvedValue(who)
      const html = renderToStaticMarkup(await DataApiPage())
      expect(html).toContain('Shop sync')
      expect(html).toContain('erp.example.com')
      return [...html.matchAll(/name="action" value="([a-z_]+)"/g)].map((m) => m[1])
    }
    expect(await controls(editor)).toEqual([])
    expect(await controls(owner)).toEqual(expect.arrayContaining(['create_api_key', 'revoke_api_key', 'create_webhook', 'rotate_webhook_secret']))
  })

  /** The key form as the page renders it, submitted the way the browser does it (no script, no JSON) */
  async function submitKeyForm(fields: Record<string, string>, cookie = '') {
    mocks.session.mockResolvedValue(owner)
    return postGrowth(
      new Request(`${ORIGIN}/api/r3r4/growth`, {
        method: 'POST',
        headers: {
          origin: ORIGIN,
          host: 'admin.residential-agent.com',
          accept: 'text/html',
          cookie,
          'content-type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({ action: 'create_api_key', scopes: 'products:read', returnTo: '/settings/data-api', ...fields }).toString(),
      }),
    )
  }
  const keyCount = () => one('SELECT count(*)::text AS v FROM tenant_open_api_key WHERE tenant_id = $1::uuid', [owner.tenantId])
  const createdAudits = () => one(`SELECT count(*)::text AS v FROM audit_log WHERE tenant_id = $1::uuid AND action = 'open_api_key.created'`, [owner.tenantId])

  it('issues one key when the same key form is submitted again, as a reload of the receipt does', async () => {
    mocks.session.mockResolvedValue(owner)
    const requestId = /name="requestId" value="([0-9a-f-]{36})"/.exec(renderToStaticMarkup(await DataApiPage()))?.[1] ?? ''
    expect(requestId).not.toBe('')
    const before = Number(await keyCount())
    const audited = Number(await createdAudits())

    const first = await submitKeyForm({ requestId, keyLabel: 'Once' })
    expect(first.status).toBe(201)
    const key = /tp_live_[0-9a-f]{36}/.exec(await first.text())?.[0] ?? ''
    expect(key).not.toBe('')
    const again = await submitKeyForm({ requestId, keyLabel: 'Once' })
    expect(again.status).toBe(303)
    expect(again.headers.get('location')).toBe(`${ORIGIN}/settings/data-api?error=api_key_already_issued`)
    expect(await keyCount()).toBe(String(before + 1))
    expect(await createdAudits()).toBe(String(audited + 1))
    // Nothing that could give the key back is stored
    expect(await one(`SELECT row_to_json(k)::text AS v FROM tenant_open_api_key k WHERE key_label = 'Once'`)).not.toContain(key)

    // A different key from the same form, as after Back, is still issued
    expect((await submitKeyForm({ requestId, keyLabel: 'Another' })).status).toBe(201)
    expect(await keyCount()).toBe(String(before + 2))
  })

  it('heads the key receipt in the language of the reader', async () => {
    const heading = async (cookie: string) => {
      const html = await (await submitKeyForm({ keyLabel: 'Heading' }, cookie)).text()
      return { lang: /<html lang="([^"]+)"/.exec(html)?.[1], h1: /<h1>([^<]+)</.exec(html)?.[1] }
    }
    expect(await heading('locale=zh-CN')).toEqual({ lang: 'zh-CN', h1: '开放接口密钥已签发（一次性回执）' })
    expect(await heading('admin_session=x; locale=en')).toEqual({ lang: 'en', h1: 'Open API Key Issued (One-Time Receipt)' })
  })

  it('removes the one-time receipt cookie on the page load that shows it, leaving the request able to read it', async () => {
    const load = async (path: string, extra: Record<string, string> = {}) => {
      const request = new NextRequest(`${ORIGIN}${path}`, { headers: { cookie: `admin_session=x; ${ONE_TIME_WEBHOOK_RECEIPT_COOKIE}=receipt`, ...extra } })
      const res = await proxy(request)
      return { request, setCookie: res.headers.get('set-cookie') ?? '', override: res.headers.get('x-middleware-set-cookie') }
    }
    const shown = await load('/settings/data-api', { 'sec-fetch-dest': 'document' })
    expect(shown.setCookie).toContain(`${ONE_TIME_WEBHOOK_RECEIPT_COOKIE}=; Path=/settings/data-api; Max-Age=0`)
    // The render of this same load still has the value
    expect(shown.request.cookies.get(ONE_TIME_WEBHOOK_RECEIPT_COOKIE)?.value).toBe('receipt')
    expect(shown.override ?? '').not.toContain(ONE_TIME_WEBHOOK_RECEIPT_COOKIE)
    // The session renewal on the same response is still there
    expect(shown.setCookie).toContain('admin_session=x')
    // A background fetch of the page and other pages leave it alone
    expect((await load('/settings/data-api', { 'sec-fetch-dest': 'empty' })).setCookie).not.toContain(ONE_TIME_WEBHOOK_RECEIPT_COOKIE)
    expect((await load('/settings/security')).setCookie).not.toContain(ONE_TIME_WEBHOOK_RECEIPT_COOKIE)
  })
})
