// The basket page's files through the running storefront server: it takes the larger body only for that request, and stays
// under the 10 MB the front proxy lets through.
import { type ClientRequest, request as httpRequest } from 'node:http'
import { createServer, type Server } from 'node:net'
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { createStaticSiteRenderer } from '@platform/renderer'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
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
let clamd: Server
// What the stand-in for clamd answers; null: it never answers
let verdict: string | null = 'stream: OK'
// How long the site lookup takes, as on a database reached over a socket
let lookupMs = 0

beforeAll(async () => {
  clamd = createServer((socket) => {
    let seen = Buffer.alloc(0)
    socket.on('error', () => {})
    socket.on('data', (chunk) => {
      seen = Buffer.concat([seen, chunk])
      if (seen.subarray(-4).equals(Buffer.alloc(4))) {
        if (verdict === null) socket.destroy()
        else socket.end(`${verdict}\0`)
      }
    })
  })
  await new Promise<void>((resolve) => clamd.listen(0, '127.0.0.1', resolve))
  vi.stubEnv('CLAMD_ADDRESS', `127.0.0.1:${(clamd.address() as { port: number }).port}`)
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
      resolveSiteTarget: async ({ hostname, pointer }) => {
        if (lookupMs) await new Promise((resolve) => setTimeout(resolve, lookupMs))
        return { tenantId: pointer.tenantId, siteId: SITE, releaseId: pointer.releaseId, canonicalSiteUrl: `https://${hostname}` }
      },
    },
  })
}, 180_000)

afterAll(async () => {
  vi.unstubAllEnvs()
  clamd?.close()
  await server?.close()
  await tdb?.close()
})

let lastCode = ''

async function send(sizes: number[], n: number, ip?: string): Promise<number> {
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
    const sent = { ...headers, 'x-inquiry-attachments': '1', ...(ip ? { 'x-real-ip': ip } : {}) }
    const req = httpRequest(`${server.url}/_api/inquiry`, { method: 'POST', agent: false, headers: sent }, (res) => {
      answered = true
      let text = ''
      res.on('data', (chunk) => (text += chunk))
      res.on('end', () => {
        lastCode = /"code":"([a-z_]+)"/.exec(text)?.[1] ?? ''
        resolve(res.statusCode ?? 0)
      })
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

const refusal = async (n: number) => {
  const before = await stored()
  const status = await send([1024], n)
  expect(await stored()).toBe(before)
  return status
}

it('refuses files that cannot be checked, and every file when no scanner is configured; a silent scanner does not', async () => {
  verdict = 'stream: Heuristics.Encrypted.PDF FOUND'
  expect(await refusal(11)).toBe(422)
  expect(lastCode).toBe('attachment_unscannable')

  const configured = process.env.CLAMD_ADDRESS
  for (const address of [undefined, '/nowhere/clamd.sock']) {
    vi.stubEnv('CLAMD_ADDRESS', address)
    expect(await refusal(address ? 13 : 12)).toBe(503)
    expect(lastCode).toBe('attachment_unavailable')
  }
  vi.stubEnv('CLAMD_ADDRESS', configured)

  verdict = null
  const before = (await stored()) ?? 0
  expect(await send([1024], 14)).toBe(202)
  expect(await stored()).toBe(before + 1)
  verdict = 'stream: OK'
}, 60_000)

/** An upload that announces a large body and never sends it: only an answer given before reading can arrive */
function announce(ip: string): { request: ClientRequest; answered: Promise<{ status: number; code: string }> } {
  const headers = { host, origin: `https://${host}`, 'content-type': 'multipart/form-data; boundary=x', 'content-length': String(5 * MIB) }
  const request = httpRequest(`${server.url}/_api/inquiry`, {
    method: 'POST',
    agent: false,
    headers: { ...headers, 'x-inquiry-attachments': '1', 'x-real-ip': ip },
  })
  const answered = new Promise<{ status: number; code: string }>((resolve) => {
    request.on('response', (res) => {
      let text = ''
      res.on('data', (chunk) => (text += chunk))
      res.on('end', () => resolve({ status: res.statusCode ?? 0, code: (JSON.parse(text) as { code: string }).code }))
    })
    request.on('error', () => {})
  })
  request.write('--x')
  return { request, answered }
}

it('holds only a few large bodies at once, per address and in all, and frees the places again', async () => {
  const held = ['198.51.100.1', '198.51.100.1', '198.51.100.2', '198.51.100.2'].map(announce)
  await new Promise((resolve) => setTimeout(resolve, 200))
  const busy = { status: 503, code: 'attachment_busy' }
  for (const ip of ['198.51.100.1', '198.51.100.3']) {
    const extra = announce(ip)
    expect(await extra.answered).toEqual(busy)
    extra.request.destroy()
  }
  for (const one of held) one.request.destroy()
  await new Promise((resolve) => setTimeout(resolve, 200))
  expect(await send([1024], 20, '198.51.100.3')).toBe(202)
}, 30_000)

it('keeps no place for a buyer who left while the limit was being looked up', async () => {
  lookupMs = 100
  for (const n of [1, 2, 3, 4, 5]) {
    const gone = announce(`198.51.100.${40 + n}`)
    await new Promise((resolve) => setTimeout(resolve, 40))
    gone.request.destroy()
  }
  await new Promise((resolve) => setTimeout(resolve, 400))
  lookupMs = 0
  expect(await send([1024], 25, '198.51.100.50')).toBe(202)
}, 30_000)

it('answers an address over its inquiry limit before reading the files', async () => {
  const ip = '198.51.100.9'
  let status = 202
  for (let n = 30; status === 202 && n < 60; n += 1) status = await send([1024], n, ip)
  expect(status).toBe(429)
  const extra = announce(ip)
  expect(await extra.answered).toEqual({ status: 429, code: 'rate_limited' })
  extra.request.destroy()
}, 60_000)
