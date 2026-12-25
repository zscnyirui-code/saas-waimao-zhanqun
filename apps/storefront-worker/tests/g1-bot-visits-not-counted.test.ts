// G1-04：线上买家站按 HTML 请求记浏览量时，爬虫与脚本的访问不计；普通浏览器照计，且只记在本站点的工作区。
import { get } from 'node:http'
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { type RunningStorefrontServer, startStorefrontServer } from '../src/server-runtime.ts'

const TENANT_A = 'c3010000-0000-4000-8000-000000000001'
const TENANT_B = 'c3010000-0000-4000-8000-000000000002'
let fx: TestDb
let server: RunningStorefrontServer
let host: string

const visit = (userAgent: string) =>
  new Promise<number>((resolve, reject) => {
    get({ host: '127.0.0.1', port: server.port, path: '/', headers: { host, 'user-agent': userAgent } }, (res) => {
      res.resume()
      res.on('end', () => resolve(res.statusCode ?? 0))
    }).on('error', reject)
  })
const pageViews = (tenantId: string) =>
  fx.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    const res = await tx.query<{ n: number }>("SELECT count(*)::int AS n FROM analytics_event WHERE tenant_id = $1 AND event_type = 'PAGE_VIEW'", [tenantId])
    return res.rows[0]?.n
  })

beforeAll(async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  fx = await createTestDb({ files: loadMigrations() })
  await fx.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    for (const [i, id] of [TENANT_A, TENANT_B].entries()) {
      await tx.query(
        "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES ($1,$2,'M','M','MY','lighting','1.0','ACTIVE')",
        [id, `bot-visits-${i}`],
      )
    }
  })
  const runtime = createPlatformBackendRuntime()
  host = runtime.siteEngine.allocatePlatformSubdomain(TENANT_A, 'bot-visits')
  await runtime.siteEngine.publishStaticRelease({
    tenantId: TENANT_A,
    releaseId: 'rel-bot-1',
    trustLevel: 'T2',
    files: { 'index.html': { content: '<!doctype html><html><body>ok</body></html>', contentType: 'text/html; charset=utf-8' } },
  })
  server = await startStorefrontServer({ port: 0, runtime, pgEdge: { edgeDb: createEntryDb(fx.appDriver, 'edge') } })
}, 180_000)
afterAll(async () => {
  await server?.close()
  await fx?.close()
  vi.unstubAllEnvs()
})

describe('storefront page view counting', () => {
  it('skips crawlers and scripts and counts an ordinary browser', async () => {
    for (const ua of ['curl/8.5.0', 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)', '']) {
      expect(await visit(ua)).toBe(200)
    }
    expect(await visit('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0 Safari/537.36')).toBe(200)
    // 记数在响应之后异步落库
    await vi.waitFor(async () => expect(await pageViews(TENANT_A)).toBeGreaterThan(0), { timeout: 10_000 })
    await new Promise((r) => setTimeout(r, 1000))
    expect(await pageViews(TENANT_A)).toBe(1)
    expect(await pageViews(TENANT_B)).toBe(0)
  })
})
