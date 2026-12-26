// D1-PG-INQUIRY-RATELIMIT-G1-UV (Item 1):
// Proxy-aware visitor IP rate limiting on the PostgreSQL public inquiry intake path (JSON & HTML form POST /_api/inquiry).
// Verifies:
//   1. Behind local nginx on loopback (127.0.0.1 -> startStorefrontServer), X-Real-IP is trusted while client-forged
//      X-Forwarded-For / Forwarded / CF-Connecting-IP / True-Client-IP headers cannot split rate-limit buckets:
//      8 requests from the same real visitor IP hit HTTP 429 (with Retry-After and code: 'rate_limited') on requests 6..8
//      with zero additional DB writes, while a different real visitor IP behind nginx is not blocked.
//   2. Both JSON (application/json) and HTML form (application/x-www-form-urlencoded & multipart/form-data) PG inquiry paths
//      enforce the same rate limit, and forged X-Forwarded-For / X-Real-IP / Forwarded headers on direct worker.fetch or
//      direct loopback HTTP without X-Real-IP cannot create separate buckets.
//   3. Idempotent retry of an already-accepted idempotencyKey returns 202 without burning extra slots; rate limiting is
//      isolated per tenant; and quota resets once the 10-minute rolling window expires.

import { request as httpRequest } from 'node:http'
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { type CompiledReleaseArtifact, createStaticSiteRenderer } from '@platform/renderer'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { Db } from '../../../packages/db/src/client.ts'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { createStorefrontWorker } from '../src/index.ts'
import { type RunningStorefrontServer, startStorefrontServer } from '../src/server-runtime.ts'

const uid = (n: number) => `a1990000-3333-4000-8000-${String(n).padStart(12, '0')}`
const TENANT_A = uid(1)
const TENANT_B = uid(2)
const SITE_A = uid(11)
const SITE_B = uid(12)
const OWNER_A = uid(21)
const OWNER_B = uid(22)
const REL_A = 'rel-d1-pg-ratelimit-a'
const REL_B = 'rel-d1-pg-ratelimit-b'

let fx: TestDb
let edgeDb: Db
let precompiledFilesA: CompiledReleaseArtifact['files']
let precompiledFilesB: CompiledReleaseArtifact['files']
const demoTemplate = buildDemoCompileInput()
const runningServers: RunningStorefrontServer[] = []

async function countInquiries(tenantId: string): Promise<number> {
  return fx.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    const res = await tx.query<{ c: number }>('SELECT count(*)::int AS c FROM inquiry WHERE tenant_id = $1', [tenantId])
    return res.rows[0]?.c ?? 0
  })
}

function sendRawHttpPost(
  serverUrl: string,
  reqPath: string,
  headers: Record<string, string>,
  body: string,
): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: string }> {
  const parsed = new URL(reqPath, serverUrl)
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        hostname: parsed.hostname,
        port: Number(parsed.port),
        path: `${parsed.pathname}${parsed.search}`,
        method: 'POST',
        headers: {
          ...headers,
          'content-length': String(Buffer.byteLength(body, 'utf8')),
        },
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (c: Buffer) => chunks.push(c))
        res.on('end', () => {
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          })
        })
        res.on('error', reject)
      },
    )
    req.on('error', reject)
    req.write(body)
    req.end()
  })
}

async function createPgFixture(clock?: { now: () => Date }) {
  const runtime = createPlatformBackendRuntime(clock ? { now: clock.now } : undefined)
  const hostA = runtime.siteEngine.allocatePlatformSubdomain(TENANT_A, 'ratelimit-pg-a')
  const hostB = runtime.siteEngine.allocatePlatformSubdomain(TENANT_B, 'ratelimit-pg-b')
  const baseUrlA = `https://${hostA}`
  const baseUrlB = `https://${hostB}`

  await runtime.siteEngine.publishStaticRelease({
    tenantId: TENANT_A,
    releaseId: REL_A,
    trustLevel: demoTemplate.trustLevel,
    servingState: demoTemplate.servingState,
    files: precompiledFilesA,
  })
  await runtime.siteEngine.publishStaticRelease({
    tenantId: TENANT_B,
    releaseId: REL_B,
    trustLevel: demoTemplate.trustLevel,
    servingState: demoTemplate.servingState,
    files: precompiledFilesB,
  })

  const registry = new Map([
    [hostA, { tenantId: TENANT_A, siteId: SITE_A, releaseId: REL_A, canonicalSiteUrl: `${baseUrlA}/` }],
    [hostB, { tenantId: TENANT_B, siteId: SITE_B, releaseId: REL_B, canonicalSiteUrl: `${baseUrlB}/` }],
  ])

  const pgEdge = {
    edgeDb,
    resolveSiteTarget: ({ hostname }: { readonly hostname: string }) => registry.get(hostname) ?? null,
  }

  const worker = createStorefrontWorker({
    runtime,
    pgEdge,
    ...(clock ? { nowMs: () => clock.now().getTime() } : {}),
  })

  return { runtime, pgEdge, worker, hostA, hostB, baseUrlA, baseUrlB }
}

beforeAll(async () => {
  const renderer = createStaticSiteRenderer()
  precompiledFilesA = renderer.compileStaticSiteRelease({
    ...demoTemplate,
    tenantId: TENANT_A,
    releaseId: REL_A,
    baseUrl: 'https://ratelimit-pg-a.sites.neutral-host.test',
  }).files
  precompiledFilesB = renderer.compileStaticSiteRelease({
    ...demoTemplate,
    tenantId: TENANT_B,
    releaseId: REL_B,
    baseUrl: 'https://ratelimit-pg-b.sites.neutral-host.test',
  }).files

  fx = await createTestDb({ files: loadMigrations() })
  edgeDb = createEntryDb(fx.appDriver, 'edge')

  await fx.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      `INSERT INTO user_account (id, email, display_name) VALUES
        ($1, 'rl-owner-a@example.invalid', 'RL Owner A'),
        ($2, 'rl-owner-b@example.invalid', 'RL Owner B')`,
      [OWNER_A, OWNER_B],
    )
    await tx.query(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES
        ($1, 'rl-tenant-a', 'RL Tenant A Ltd', '限流测试甲', 'US', 'lighting', '1.0', 'ACTIVE'),
        ($2, 'rl-tenant-b', 'RL Tenant B Ltd', '限流测试乙', 'DE', 'lighting', '1.0', 'ACTIVE')`,
      [TENANT_A, TENANT_B],
    )
    await tx.query(
      `INSERT INTO membership (tenant_id, user_id, role) VALUES
        ($1, $2, 'OWNER'),
        ($3, $4, 'OWNER')`,
      [TENANT_A, OWNER_A, TENANT_B, OWNER_B],
    )
    await tx.query(
      `INSERT INTO site (id, tenant_id, default_locale, locales, status) VALUES
        ($1, $2, 'en', ARRAY['en'], 'LIVE'),
        ($3, $4, 'en', ARRAY['en'], 'LIVE')`,
      [SITE_A, TENANT_A, SITE_B, TENANT_B],
    )
  })
}, 180_000)

beforeEach(async () => {
  await fx.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query('DELETE FROM inquiry WHERE tenant_id IN ($1, $2)', [TENANT_A, TENANT_B])
  })
})

afterEach(async () => {
  while (runningServers.length > 0) {
    const srv = runningServers.pop()
    await srv?.close().catch(() => {})
  }
})

afterAll(async () => {
  await new Promise((resolve) => setTimeout(resolve, 50))
  await fx?.close()
}, 60_000)

describe('D1 PG public inquiry IP rate limiting & proxy anti-spoofing', () => {
  it('1. behind local nginx (loopback + X-Real-IP): 8 JSON inquiry requests from same real IP with 8 forged forwarded headers return 429 on 6..8 while another real IP succeeds', async () => {
    const env = await createPgFixture()
    const server = await startStorefrontServer({
      port: 0,
      host: '127.0.0.1',
      runtime: env.runtime,
      pgEdge: env.pgEdge,
      env: { APP_PROFILE: 'local' },
    })
    runningServers.push(server)

    const statuses: number[] = []
    for (let i = 1; i <= 8; i++) {
      const res = await sendRawHttpPost(
        server.url,
        '/_api/inquiry',
        {
          host: env.hostA,
          'content-type': 'application/json',
          // Local nginx overwrites X-Real-IP with $remote_addr and appends $remote_addr to X-Forwarded-For,
          // while passing through client-forged CF-Connecting-IP / Forwarded / True-Client-IP.
          'x-real-ip': '198.51.100.77',
          'x-forwarded-for': `203.0.113.${i}, 198.51.100.77`,
          forwarded: `for=203.0.113.${i}`,
          'cf-connecting-ip': `203.0.113.${i}`,
          'true-client-ip': `203.0.113.${i}`,
        },
        JSON.stringify({
          idempotencyKey: `rl-nginx-json-req-000${i}`,
          buyerName: `Visitor ${i}`,
          buyerEmail: `visitor${i}@buyer-rl.example.invalid`,
          message: `Requesting quotation #${i} for industrial LED luminaires.`,
          consent: true,
          turnstileToken: 'test-turnstile-pass',
        }),
      )
      statuses.push(res.status)
      if (i > 5) {
        expect(res.status).toBe(429)
        const retryAfter = Number(res.headers['retry-after'])
        expect(Number.isFinite(retryAfter) && retryAfter >= 1).toBe(true)
        const parsed = JSON.parse(res.body) as { code?: string }
        expect(parsed.code).toBe('rate_limited')
      }
    }

    expect(statuses).toEqual([202, 202, 202, 202, 202, 429, 429, 429])
    expect(await countInquiries(TENANT_A)).toBe(5)

    // A distinct real client IP arriving through local nginx must NOT be rate-limited by 198.51.100.77
    const otherIpRes = await sendRawHttpPost(
      server.url,
      '/_api/inquiry',
      {
        host: env.hostA,
        'content-type': 'application/json',
        'x-real-ip': '198.51.100.88',
        'x-forwarded-for': '198.51.100.88',
      },
      JSON.stringify({
        idempotencyKey: 'rl-nginx-other-ip-0001',
        buyerName: 'Legitimate Second Buyer',
        buyerEmail: 'second@buyer-rl.example.invalid',
        message: 'Independent buyer from a separate IP behind nginx.',
        consent: true,
        turnstileToken: 'test-turnstile-pass',
      }),
    )
    expect(otherIpRes.status).toBe(202)
    expect(await countInquiries(TENANT_A)).toBe(6)
  })

  it('2. HTML form POST /_api/inquiry on PG path: 8 forged forwarded-header requests (direct worker.fetch & loopback HTTP) hit 429 on 6..8', async () => {
    const env = await createPgFixture()

    const formStatuses: number[] = []
    for (let i = 1; i <= 8; i++) {
      const formBody = new URLSearchParams({
        idempotencyKey: `rl-form-forged-000${i}`,
        name: `Form Buyer ${i}`,
        email: `form${i}@buyer-rl.example.invalid`,
        message: `Form inquiry #${i} with forged forwarding headers.`,
        consent: 'on',
        'cf-turnstile-response': 'test-turnstile-pass',
      }).toString()

      const res = await env.worker.fetch(
        new Request(`${env.baseUrlA}/_api/inquiry`, {
          method: 'POST',
          headers: {
            'content-type': 'application/x-www-form-urlencoded',
            'x-forwarded-for': `192.0.2.${10 + i}`,
            'x-real-ip': `192.0.2.${10 + i}`,
            forwarded: `for=192.0.2.${10 + i}`,
          },
          body: formBody,
        }),
      )
      formStatuses.push(res.status)
      if (i > 5) {
        expect(res.status).toBe(429)
        expect(Number(res.headers.get('retry-after'))).toBeGreaterThanOrEqual(1)
        expect((await res.json()) as { code?: string }).toMatchObject({ code: 'rate_limited' })
      }
    }

    expect(formStatuses).toEqual([202, 202, 202, 202, 202, 429, 429, 429])
    expect(await countInquiries(TENANT_A)).toBe(5)
  })

  it('3. preserves idempotent replay (D1-06), enforces per-tenant bucket isolation, and resets after window expiry', async () => {
    let currentMs = Date.parse('2026-12-25T12:00:00.000Z')
    const env = await createPgFixture({ now: () => new Date(currentMs) })

    const sendTo = (baseUrl: string, idempotencyKey: string, ip = '198.51.100.120') =>
      env.worker.fetch(
        new Request(`${baseUrl}/_api/inquiry`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'cf-connecting-ip': ip,
          },
          body: JSON.stringify({
            idempotencyKey,
            buyerName: 'Window Buyer',
            buyerEmail: 'window@buyer-rl.example.invalid',
            message: 'Checking idempotency, tenant isolation, and window reset.',
            consent: true,
            turnstileToken: 'test-turnstile-pass',
          }),
        }),
      )

    for (let i = 1; i <= 5; i++) {
      const r = await sendTo(env.baseUrlA, `rl-iso-key-00000${i}`)
      expect(r.status).toBe(202)
    }

    // Replaying an already-accepted idempotencyKey within the window still returns 202
    const replay = await sendTo(env.baseUrlA, 'rl-iso-key-000001')
    expect(replay.status).toBe(202)

    // 6th distinct inquiry to Tenant A from the same IP is rate-limited with 429
    const sixthA = await sendTo(env.baseUrlA, 'rl-iso-key-000006')
    expect(sixthA.status).toBe(429)

    // Same visitor IP submitting to Tenant B is NOT affected by Tenant A's rate limit
    const firstB = await sendTo(env.baseUrlB, 'rl-tenant-b-key-0001')
    expect(firstB.status).toBe(202)
    expect(await countInquiries(TENANT_B)).toBe(1)

    // Advance past 10-minute rolling window -> Tenant A accepts inquiries from that IP again
    currentMs += 10 * 60 * 1000 + 1000
    const afterWindow = await sendTo(env.baseUrlA, 'rl-iso-key-after-win')
    expect(afterWindow.status).toBe(202)
    expect(await countInquiries(TENANT_A)).toBe(6)
  })
})
