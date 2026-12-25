// D1-06: one submission sent twice stores one inquiry and notifies the merchant's webhook once.
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { createStaticSiteRenderer } from '@platform/renderer'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { createStorefrontWorker } from '../src/index.ts'

const uid = (n: number) => `d1e00000-2222-4000-8000-${String(n).padStart(12, '0')}`
const SHOPS = [
  { key: 'a', tenantId: uid(1), siteId: uid(11), releaseId: 'rel-d1once-a' },
  { key: 'b', tenantId: uid(2), siteId: uid(12), releaseId: 'rel-d1once-b' },
] as const

let fx: TestDb
const hooked: string[] = []
const hosts = new Map<string, string>()
let worker: ReturnType<typeof createStorefrontWorker>

async function platform<R>(sql: string, params: unknown[] = []) {
  return fx.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query<R>(sql, params)).rows
  })
}

beforeAll(async () => {
  fx = await createTestDb({ files: loadMigrations(), cache: false })
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      hooked.push(new URL(url).hostname)
      return new Response('ok')
    }),
  )
  const runtime = createPlatformBackendRuntime()
  const demo = buildDemoCompileInput()
  for (const shop of SHOPS) {
    await platform(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, $2, 'Once Ltd', '一次', 'MY', 'lighting', '1.0', 'ACTIVE')`,
      [shop.tenantId, `d1once-${shop.key}`],
    )
    await platform(`INSERT INTO site (id, tenant_id, default_locale, locales, status) VALUES ($1, $2, 'en', ARRAY['en'], 'LIVE')`, [shop.siteId, shop.tenantId])
    await platform(`INSERT INTO tenant_webhook_endpoint (tenant_id, target_url, signing_secret_ref) VALUES ($1, $2, $3)`, [
      shop.tenantId,
      `https://hooks-${shop.key}.example/in`,
      'x'.repeat(16),
    ])
    const host = runtime.siteEngine.allocatePlatformSubdomain(shop.tenantId, `d1once-${shop.key}`)
    hosts.set(shop.key, host)
    const artifact = createStaticSiteRenderer().compileStaticSiteRelease({
      ...demo,
      tenantId: shop.tenantId,
      releaseId: shop.releaseId,
      baseUrl: `https://${host}`,
    })
    const release = { tenantId: shop.tenantId, releaseId: shop.releaseId }
    await runtime.siteEngine.publishStaticRelease({ ...release, trustLevel: 'T2', servingState: 'NORMAL', files: artifact.files })
    await runtime.adapters.edgeKv.putRoute({ hostname: host, ...release, storagePrefix: `releases/${shop.tenantId}/${shop.releaseId}` })
  }
  worker = createStorefrontWorker({
    runtime,
    pgEdge: {
      edgeDb: createEntryDb(fx.appDriver, 'edge'),
      resolveSiteTarget: ({ pointer }) => {
        const shop = SHOPS.find((s) => s.tenantId === pointer.tenantId)
        if (!shop) return null
        return { tenantId: shop.tenantId, siteId: shop.siteId, releaseId: pointer.releaseId, canonicalSiteUrl: `https://${hosts.get(shop.key)}/` }
      },
    },
  })
}, 60_000)

afterAll(async () => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  await fx?.close()
})

const submit = (shop: 'a' | 'b', key: string) =>
  worker.fetch(
    new Request(`https://${hosts.get(shop)}/_api/inquiry`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: `https://${hosts.get(shop)}` },
      body: JSON.stringify({
        idempotencyKey: key,
        name: 'Elena Vance',
        email: 'buyer@once.test',
        message: 'Please quote 200 units.',
        consent: true,
        'cf-turnstile-response': 'test-turnstile-pass',
      }),
    }),
  )

describe('D1-06 the same submission sent twice', () => {
  it('stores one inquiry and fires one inquiry.created webhook, for each shop', async () => {
    const key = 'once-0000000000000001'
    const answers = await Promise.all([submit('a', key), submit('a', key), submit('b', key)])
    expect(answers.map((r) => r.status)).toEqual([202, 202, 202])
    expect(await answers[0]?.json()).toStrictEqual(await answers[1]?.json())
    await new Promise((resolve) => setTimeout(resolve, 1500))

    const rows = await platform<{ tenant_id: string }>('SELECT tenant_id::text FROM inquiry WHERE idempotency_key = $1 ORDER BY tenant_id', [key])
    expect(rows.map((r) => r.tenant_id)).toEqual([SHOPS[0].tenantId, SHOPS[1].tenantId])
    expect(hooked.sort()).toEqual(['hooks-a.example', 'hooks-b.example'])
    const sent = await platform<{ tenant_id: string }>('SELECT tenant_id::text FROM tenant_webhook_delivery ORDER BY tenant_id')
    expect(sent.map((r) => r.tenant_id)).toEqual([SHOPS[0].tenantId, SHOPS[1].tenantId])
  }, 30_000)
})
