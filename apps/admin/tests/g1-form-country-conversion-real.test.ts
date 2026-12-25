// G1-01 / G1-03 / G1-05：线上买家站记下访客国家、开始填询价表单与提交；每日汇总写出访客与询盘两条序列，首页才能算转化率。
import { readFileSync } from 'node:fs'
import { get, request as httpRequest } from 'node:http'
import path from 'node:path'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createPlatformBackendRuntime } from '../../../packages/orchestration/src/index.ts'

let db: ReturnType<typeof createEntryDb>
vi.mock('@/server/db', () => ({ getDb: async () => db }))

import { readConversionSummary } from '@/app/api/analytics/conversion-summary/conversion-coverage'
import { loadFunnelStoredCounts } from '@/app/mobile/analytics/funnel/load-stored-counts'
import { loadMobileSlices } from '@/server/mobile-analytics'

const id = (kind: string, n: number) => `d403000${kind}-0000-4000-8000-00000000000${n}`
const session = (n: number) => ({ tenantId: id('1', n), userId: id('2', n) }) as Parameters<typeof loadFunnelStoredCounts>[0]
const AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0 Safari/537.36'
const STOREFRONT_SERVER = path.resolve(__dirname, '../../storefront-worker/src/server-runtime.ts')
const ROLLUP = path.resolve(__dirname, '../../../infra/deploy/rollup-analytics-daily.mjs')
const FORM = '<!doctype html><html><body><form method="post" action="/_api/inquiry"><input name="email"></form></body></html>'
let fx: TestDb
let server: { port: number; close(): Promise<void> }
let host = ''

const call = (method: string, url: string, headers: Record<string, string> = {}, body = '') =>
  new Promise<{ status: number; text: string }>((resolve, reject) => {
    const req = (method === 'GET' ? get : httpRequest)(
      { host: '127.0.0.1', port: server.port, path: url, method, headers: { host, 'user-agent': AGENT, ...headers } },
      (res) => {
        let text = ''
        res.on('data', (chunk) => {
          text += chunk
        })
        res.on('end', () => resolve({ status: res.statusCode ?? 0, text }))
      },
    )
    req.on('error', reject)
    if (method !== 'GET') req.end(body)
  })
const platform = <T>(sql: string, params: unknown[] = []) =>
  fx.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query<T>(sql, params)).rows
  })
const events = () =>
  platform<{ type: string; hash: string; country: string | null }>(
    'SELECT event_type AS type, visitor_hash AS hash, country FROM analytics_event WHERE tenant_id = $1 ORDER BY occurred_at',
    [id('1', 1)],
  )

beforeAll(async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('DATABASE_URL', 'postgres://test')
  fx = await createTestDb({ files: loadMigrations() })
  db = createEntryDb(fx.appDriver, 'admin')
  await fx.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    for (const n of [1, 2]) {
      await tx.query("INSERT INTO user_account(id,email,display_name) VALUES ($1,$2,'Owner')", [id('2', n), `forms${n}@example.test`])
      await tx.query(
        "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES ($1,$2,'M','M','MY','lighting','1.0','ACTIVE')",
        [id('1', n), `forms-${n}`],
      )
      await tx.query("INSERT INTO membership(tenant_id,user_id,role) VALUES ($1,$2,'OWNER')", [id('1', n), id('2', n)])
    }
  })
  const runtime = createPlatformBackendRuntime()
  host = runtime.siteEngine.allocatePlatformSubdomain(id('1', 1), 'forms-1')
  const page = { content: FORM, contentType: 'text/html; charset=utf-8' }
  await runtime.siteEngine.publishStaticRelease({
    tenantId: id('1', 1),
    releaseId: 'rel-forms-1',
    trustLevel: 'T2',
    files: { 'index.html': page, 'contact/index.html': page },
  })
  const { startStorefrontServer } = await import(STOREFRONT_SERVER)
  server = await startStorefrontServer({ port: 0, runtime, pgEdge: { edgeDb: createEntryDb(fx.appDriver, 'edge') } })
}, 180_000)
afterAll(async () => {
  await server?.close()
  await fx?.close()
  vi.unstubAllEnvs()
})

describe('buyer form, country and conversion figures', () => {
  it('records the country and a started form under the page view hash, and counts it as a drop-off until it is sent', async () => {
    const page = await call('GET', '/contact/', { 'cf-ipcountry': 'DE' })
    expect(page.text).toContain('<script src="/_api/form.js" defer></script>')
    expect((await call('GET', '/_api/form.js')).text).toContain('sendBeacon')
    await vi.waitFor(async () => expect((await events()).length).toBe(1), { timeout: 10_000 })
    expect((await call('POST', '/_api/form-start', { 'cf-ipcountry': 'DE', 'x-visitor-seed': 'forged' }, '/contact/')).status).toBe(204)
    expect((await call('POST', '/_api/form-start', { origin: 'https://elsewhere.example' }, '/contact/')).status).toBe(403)

    const stored = await events()
    expect(stored.map((e) => [e.type, e.country])).toEqual([
      ['PAGE_VIEW', 'DE'],
      ['FORM_START', 'DE'],
    ])
    expect(stored[1]?.hash).toBe(stored[0]?.hash)
    expect((await loadFunnelStoredCounts(session(1)))?.windows['7d']).toMatchObject({ formDropOffs: 1 })
    expect((await loadMobileSlices(session(1)))?.country).toEqual([{ code: 'DE', views: 1 }])
    expect((await loadFunnelStoredCounts(session(2)))?.windows['7d']).toMatchObject({ formDropOffs: 0 })
    expect((await loadMobileSlices(session(2)))?.country).toEqual([])

    const sent = await call(
      'POST',
      '/_api/inquiry',
      { 'content-type': 'application/x-www-form-urlencoded' },
      'name=B&email=b%40example.test&message=price+please&consent=on&cf-turnstile-response=test-turnstile-pass',
    )
    expect(sent.status, sent.text).toBeLessThan(400)
    expect((await events()).map((e) => e.type)).toEqual(['PAGE_VIEW', 'FORM_START', 'FORM_SUBMIT'])
    expect((await loadFunnelStoredCounts(session(1)))?.windows['7d']).toMatchObject({ formDropOffs: 0 })
  })

  it('rolls up visitors and inquiries, zero days included, so the seven-day conversion rate is a number', async () => {
    await platform(
      `INSERT INTO analytics_event(tenant_id,occurred_at,event_type,visitor_hash,page_path)
       SELECT $1::uuid, now() - interval '7 days', 'PAGE_VIEW', repeat(c, 64), '/' FROM unnest(ARRAY['a','b','d','e']) AS c`,
      [id('1', 1)],
    )
    await platform(`INSERT INTO inquiry(tenant_id,channel,message,received_at) VALUES ($1,'WEB_FORM','hi', now() - interval '2 days')`, [id('1', 1)])
    const script = readFileSync(ROLLUP, 'utf8')
    const sql = script.slice(script.indexOf('const sql = `') + 13, script.indexOf('COMMIT;`') + 7)
    await fx.admin.exec(sql)
    await fx.admin.exec(sql)

    expect(await readConversionSummary(db, session(1), 7, 'complete')).toMatchObject({ seriesStatus: 'COMPLETE', visitors: 4, inquiries: 1, rate: 25 })
    // a workspace that never had a page view has no measured days
    expect(await readConversionSummary(db, session(2), 7, 'complete')).toMatchObject({ seriesStatus: 'INCOMPLETE_SERIES', rate: null })
  })
})
