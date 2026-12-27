// The basket page's files through the running storefront server: it takes the larger body only for that request, and stays
// under the 10 MB the front proxy lets through.
import { request as httpRequest } from 'node:http'
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { createStaticSiteRenderer } from '@platform/renderer'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { startStorefrontServer } from '../src/serve.ts'
import type { RunningStorefrontServer } from '../src/server-runtime.ts'

const uid = (n: number) => `b2500000-3333-4000-8000-${String(n).padStart(12, '0')}`
const TENANT = uid(1)
const SITE = uid(11)
const MIB = 1024 * 1024

let tdb: TestDb
let server: RunningStorefrontServer
let host: string

beforeAll(async () => {
  tdb = await createTestDb({ files: loadMigrations() })
  await tdb.admin.exec(`
    SET ROLE app_platform;
    INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
      VALUES ('${TENANT}', 'basket-files', 'Basket Files Ltd', 'Files', 'VN', 'lighting', '1.0', 'ACTIVE');
    INSERT INTO site (id, tenant_id, default_locale, locales, status) VALUES ('${SITE}', '${TENANT}', 'en', ARRAY['en'], 'LIVE');
    RESET ROLE;
  `)
  const runtime = createPlatformBackendRuntime()
  host = runtime.siteEngine.allocatePlatformSubdomain(TENANT, 'basket-files')
  const release = createStaticSiteRenderer().compileStaticSiteRelease({
    ...buildDemoCompileInput(),
    tenantId: TENANT,
    releaseId: 'rel-basket-1',
    baseUrl: `https://${host}`,
  })
  await runtime.siteEngine.publishStaticRelease({ tenantId: TENANT, releaseId: 'rel-basket-1', trustLevel: 'T2', files: release.files })
  server = await startStorefrontServer({
    port: 0,
    host: '127.0.0.1',
    env: {},
    runtime,
    pgEdge: {
      edgeDb: createEntryDb(tdb.appDriver, 'edge'),
      resolveSiteTarget: ({ hostname, pointer }) => ({
        tenantId: pointer.tenantId,
        siteId: SITE,
        releaseId: pointer.releaseId,
        canonicalSiteUrl: `https://${hostname}`,
      }),
    },
  })
}, 180_000)

afterAll(async () => {
  await server?.close()
  await tdb?.close()
})

async function send(sizes: number[], n: number): Promise<number> {
  const form = new FormData()
  const payload = { name: 'Buyer', email: `files${n}@buyer.example.test`, message: 'Drawings.', consent: true, idempotencyKey: `b25-server-files-${n}` }
  form.append('payload', JSON.stringify({ ...payload, 'cf-turnstile-response': 'test-turnstile-pass' }))
  for (const [i, size] of sizes.entries()) {
    const bytes = new Uint8Array(size)
    bytes.set(Buffer.from('%PDF-1.4'))
    form.append('attachments', new Blob([bytes]), `drawing-${i}.pdf`)
  }
  const encoded = new Request('http://local.invalid/', { method: 'POST', body: form })
  const body = Buffer.from(await encoded.arrayBuffer())
  return new Promise((resolve, reject) => {
    let answered = false
    const headers = { host, origin: `https://${host}`, 'content-type': encoded.headers.get('content-type') ?? '', 'content-length': String(body.length) }
    const req = httpRequest(`${server.url}/_api/inquiry`, { method: 'POST', agent: false, headers: { ...headers, 'x-inquiry-attachments': '1' } }, (res) => {
      answered = true
      res.resume()
      res.on('end', () => resolve(res.statusCode ?? 0))
    })
    req.on('error', (error) => {
      if (!answered) reject(error)
    })
    req.end(body)
  })
}

const stored = () =>
  tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query<{ n: number }>('SELECT count(*)::int AS n FROM inquiry_attachment_file')).rows[0]?.n
  })

it('takes two files of 4.5 MB and refuses three of them together', async () => {
  expect(await send([4.5 * MIB, 4.5 * MIB], 1)).toBe(202)
  expect(await stored()).toBe(2)
  expect(await send([4.5 * MIB, 4.5 * MIB, 4.5 * MIB], 2)).toBe(413)
  expect(await stored()).toBe(2)
}, 60_000)
