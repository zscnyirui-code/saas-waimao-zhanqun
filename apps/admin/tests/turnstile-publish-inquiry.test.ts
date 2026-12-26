// A merchant publishes through the admin action into the static root, and a buyer inquiry goes through the real storefront
// server: the Turnstile pair comes from secrets.json-style names, tokens are checked by the live adapter. Keys are Cloudflare's
// public test keys. siteverify is stubbed with their documented behaviour; TURNSTILE_LIVE_PROOF=1 calls Cloudflare instead.
import { mkdtempSync, rmSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
// @ts-expect-error -- the launcher helper is plain .mjs without type declarations
import { applyTurnstileKeys } from '../../../tools/dev/app-env.mjs'
import { type RunningStorefrontServer, startStorefrontServer } from '../../storefront-worker/src/server-runtime.ts'
import { publishReleaseAction } from '../src/app/editor/actions'
import { createHomeDraft, loadHomeDraft } from '../src/server/pages'
import type { AdminSession } from '../src/server/session'

const { sessionRef, getDb } = vi.hoisted(() => ({ sessionRef: { current: null as AdminSession | null }, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb }))
vi.mock('@/server/session', () => ({
  currentSession: async () => sessionRef.current,
  requireSession: async () => {
    if (!sessionRef.current) throw new Error('unauthenticated')
    return sessionRef.current
  },
}))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))

const SITE_KEY = '1x00000000000000000000AA'
const ALWAYS_OK_KEY = '1x0000000000000000000000000000000AA'
const ALWAYS_NO_KEY = '2x0000000000000000000000000000000AA'
const TOKEN = 'XXXX.DUMMY.TOKEN.XXXX'
const ROOT_DOMAIN = 'sites.neutral-host.test'
const uid = (n: number) => `b7a50000-0000-4000-8000-${String(n).padStart(12, '0')}`
const A = { tenant: uid(1), site: uid(2), owner: uid(3), slug: 'turnstile-alpha' }
const B = { tenant: uid(11), site: uid(12), owner: uid(13), slug: 'turnstile-bravo' }
const HOST_A = `${A.slug}.${ROOT_DOMAIN}`
const HOST_B = `${B.slug}.${ROOT_DOMAIN}`

function send(port: number, host: string, pathname: string, body?: string, headers: Record<string, string> = {}) {
  return new Promise<{ status: number; body: string; csp: string }>((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, path: pathname, method: body ? 'POST' : 'GET', headers: { host, ...headers } }, (res) => {
      const chunks: Buffer[] = []
      res.on('data', (c: Buffer) => chunks.push(c))
      res.on('end', () =>
        resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8'), csp: String(res.headers['content-security-policy'] ?? '') }),
      )
    })
    req.on('error', reject)
    req.end(body)
  })
}

describe('Turnstile: publish, then a buyer inquiry through the storefront server', () => {
  let fx: TestDb
  let db: Db
  let staticRoot: string
  const servers: RunningStorefrontServer[] = []

  beforeAll(async () => {
    staticRoot = mkdtempSync(path.join(tmpdir(), 'turnstile-publish-'))
    vi.stubEnv('STOREFRONT_STATIC_ROOT', staticRoot)
    vi.stubEnv('PLATFORM_SITE_ROOT_DOMAIN', ROOT_DOMAIN)
    // what run-admin.mjs does for the process that compiles pages
    const adminEnv: Record<string, string> = {}
    applyTurnstileKeys(adminEnv, { TURNSTILE_SITE_KEY: SITE_KEY, TURNSTILE_SECRET_KEY: ALWAYS_OK_KEY }, { secret: false })
    vi.stubEnv('TURNSTILE_SITE_KEY', adminEnv.TURNSTILE_SITE_KEY ?? '')
    if (!process.env.TURNSTILE_LIVE_PROOF) {
      vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
        expect(url).toBe('https://challenges.cloudflare.com/turnstile/v0/siteverify')
        const form = init.body as URLSearchParams
        return Response.json({ success: form.get('secret') === ALWAYS_OK_KEY && form.get('response') === TOKEN })
      })
    }

    fx = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
    db = createEntryDb(fx.appDriver, 'admin')
    getDb.mockResolvedValue(db)
    await fx.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      for (const t of [A, B]) {
        await tx.query(
          `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
           VALUES ($1::uuid, $2, $2, $2, 'MY', 'lighting', '1.0', 'ACTIVE')`,
          [t.tenant, t.slug],
        )
        await tx.query(`INSERT INTO user_account (id, email, display_name) VALUES ($1::uuid, $2, 'Owner')`, [t.owner, `owner@${t.slug}.test`])
        await tx.query(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1::uuid, $2::uuid, 'OWNER', 'ACTIVE')`, [t.tenant, t.owner])
        await tx.query(`INSERT INTO site (id, tenant_id, default_locale, locales) VALUES ($1::uuid, $2::uuid, 'en', ARRAY['en']::text[])`, [t.site, t.tenant])
      }
    })
    for (const t of [A, B]) {
      sessionRef.current = { tenantId: t.tenant, userId: t.owner }
      await createHomeDraft(db, sessionRef.current, t.site, 'en', {
        root: { props: { title: `${t.slug} home`, description: `${t.slug} official export manufacturing site.` } },
        content: [
          { type: 'Hero', props: { id: 'hero-1', _v: 1, headline: `${t.slug} home`, subheadline: 'OEM supply.', media: { kind: 'none' }, align: 'start' } },
          {
            type: 'InquiryForm',
            props: {
              id: 'inq-1',
              _v: 1,
              title: 'Request a quote',
              extraFields: ['company'],
              submitLabel: 'Send',
              consentText: 'We reply to this inquiry.',
              successMessage: 'Thank you.',
            },
          },
        ],
      })
      const draft = await loadHomeDraft(db, sessionRef.current, 'en')
      if (draft.status !== 'ok' || !draft.page) throw new Error('no draft')
      const published = await publishReleaseAction(draft.page, 'en')
      expect(published).toMatchObject({ ok: true })
    }

    for (const secret of [ALWAYS_OK_KEY, ALWAYS_NO_KEY]) {
      // what run-storefront.mjs does with an upper-case secrets.json
      const env: Record<string, string> = { APP_PROFILE: 'local', STOREFRONT_STATIC_ROOT: staticRoot }
      applyTurnstileKeys(env, { TURNSTILE_SITE_KEY: SITE_KEY, TURNSTILE_SECRET_KEY: secret })
      servers.push(
        await startStorefrontServer({
          port: 0,
          host: '127.0.0.1',
          staticRootDir: staticRoot,
          platformSiteRootDomain: ROOT_DOMAIN,
          env,
          pgEdge: { edgeDb: createEntryDb(fx.appDriver, 'edge') },
        }),
      )
    }
  }, 180_000)

  afterAll(async () => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    for (const s of servers) await s.close()
    await fx?.close()
    if (staticRoot) rmSync(staticRoot, { recursive: true, force: true })
  })

  const stored = () =>
    fx.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<{ tenant_id: string; buyer_email: string }>('SELECT tenant_id::text, buyer_email FROM inquiry ORDER BY created_at')).rows
    })

  const inquiry = (key: string, token?: string) =>
    JSON.stringify({
      idempotencyKey: key,
      buyerName: 'Test Buyer',
      buyerEmail: 'buyer@example.com',
      message: 'Please quote 500 pcs.',
      consent: true,
      ...(token ? { 'cf-turnstile-response': token } : {}),
    })
  const post = (server: number, host: string, body: string, origin = `https://${host}`) =>
    send(servers[server]?.port ?? 0, host, '/_api/inquiry', body, { 'content-type': 'application/json', origin })

  it('published page carries the widget and the CSP allows it', async () => {
    const page = await send(servers[0]?.port ?? 0, HOST_A, '/')
    expect(page.status).toBe(200)
    expect(page.body).toContain(`data-sitekey="${SITE_KEY}"`)
    expect(page.body).toContain('data-turnstile-container="true"')
    expect(page.csp).toContain('https://challenges.cloudflare.com')
    expect(page.body).not.toContain(ALWAYS_OK_KEY)
  })

  it('refuses without a token, with a rejected token and from another tenant host, storing nothing', async () => {
    expect((await post(0, HOST_A, inquiry('turnstile-no-token-0001'))).status).toBe(403)
    expect((await post(1, HOST_A, inquiry('turnstile-rejected-0001', TOKEN))).status).toBe(403)
    expect((await post(0, HOST_B, inquiry('turnstile-cross-host-0001', TOKEN), `https://${HOST_A}`)).status).toBe(403)
    expect((await post(0, `nobody.${ROOT_DOMAIN}`, inquiry('turnstile-unknown-0001', TOKEN))).status).toBe(404)
    expect(await stored()).toEqual([])
  })

  it('stores a passing inquiry once, for the tenant of the host', async () => {
    const first = await post(0, HOST_A, inquiry('turnstile-pass-000001', TOKEN))
    expect(first.status, first.body).toBeLessThan(300)
    const again = await post(0, HOST_A, inquiry('turnstile-pass-000001', TOKEN))
    expect(again.status, again.body).toBeLessThan(300)
    expect(await stored()).toEqual([{ tenant_id: A.tenant, buyer_email: 'buyer@example.com' }])
  })
})
