// G1-02 / G1-05：周报里的访客数来自线上买家站记下的访客哈希。同一页面的两个浏览器算两位访客，一个浏览器看两页算一位；
// 库里只有哈希，没有来源地址和浏览器标识；两个工作区互不计入。
import { get } from 'node:http'
import path from 'node:path'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createPlatformBackendRuntime } from '../../../packages/orchestration/src/index.ts'

vi.mock('@/server/verification-mail', () => ({ sendMail: vi.fn(async () => true) }))

import { sendTestWeeklyReport } from '@/server/weekly-report-settings'

const id = (kind: string, n: number) => `d401000${kind}-0000-4000-8000-00000000000${n}`
const CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0 Safari/537.36'
const SAFARI = 'Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Mobile/15E148 Safari/604.1'
let fx: TestDb
// 按变量路径载入，后台的类型检查不展开买家站服务的源码。
const STOREFRONT_SERVER = path.resolve(__dirname, '../../storefront-worker/src/server-runtime.ts')
let server: { port: number; close(): Promise<void> }
const hosts: string[] = []

const visit = (n: number, path: string, userAgent: string, address?: string) =>
  new Promise<number>((resolve, reject) => {
    const headers = { host: hosts[n - 1], 'user-agent': userAgent, ...(address ? { 'x-real-ip': address } : {}) }
    get({ host: '127.0.0.1', port: server.port, path, headers }, (res) => {
      res.resume()
      res.on('end', () => resolve(res.statusCode ?? 0))
    }).on('error', reject)
  })
const events = (n: number) =>
  fx.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query<{ visitor_hash: string }>('SELECT visitor_hash FROM analytics_event WHERE tenant_id = $1', [id('1', n)])).rows
  })
const reportedVisitors = async (n: number) => {
  const session = { tenantId: id('1', n), userId: id('2', n) } as Parameters<typeof sendTestWeeklyReport>[1]
  const report = await sendTestWeeklyReport(createEntryDb(fx.appDriver, 'admin'), session, {
    enabled: true,
    locale: 'en',
    recipients: [`visitors${n}@example.test`],
  })
  return report.summary.visitorsCount
}

beforeAll(async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  fx = await createTestDb({ files: loadMigrations() })
  await fx.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    for (const n of [1, 2]) {
      await tx.query("INSERT INTO user_account(id,email,display_name) VALUES ($1,$2,'Owner')", [id('2', n), `visitors${n}@example.test`])
      await tx.query(
        "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES ($1,$2,'M','M','MY','lighting','1.0','ACTIVE')",
        [id('1', n), `visitors-${n}`],
      )
      await tx.query("INSERT INTO membership(tenant_id,user_id,role) VALUES ($1,$2,'OWNER')", [id('1', n), id('2', n)])
    }
  })
  const runtime = createPlatformBackendRuntime()
  const page = { content: '<!doctype html><html><body>ok</body></html>', contentType: 'text/html; charset=utf-8' }
  for (const n of [1, 2]) {
    hosts.push(runtime.siteEngine.allocatePlatformSubdomain(id('1', n), `visitors-${n}`))
    await runtime.siteEngine.publishStaticRelease({
      tenantId: id('1', n),
      releaseId: `rel-visitors-${n}`,
      trustLevel: 'T2',
      files: { 'index.html': page, 'about/index.html': page },
    })
  }
  const { startStorefrontServer } = await import(STOREFRONT_SERVER)
  server = await startStorefrontServer({ port: 0, runtime, pgEdge: { edgeDb: createEntryDb(fx.appDriver, 'edge') } })
}, 180_000)
afterAll(async () => {
  await server?.close()
  await fx?.close()
  vi.unstubAllEnvs()
})

describe('visitor counting on the published site', () => {
  it('counts two browsers as two visitors and one browser on two pages as one, per workspace', async () => {
    expect(await visit(1, '/', CHROME, '203.0.113.7')).toBe(200)
    expect(await visit(1, '/', SAFARI, '203.0.113.7')).toBe(200)
    expect(await visit(2, '/', CHROME, '203.0.113.7')).toBe(200)
    expect(await visit(2, '/about/', CHROME, '203.0.113.7')).toBe(200)
    await vi.waitFor(async () => expect((await events(1)).length + (await events(2)).length).toBe(4), { timeout: 10_000 })

    expect([await reportedVisitors(1), await reportedVisitors(2)]).toEqual([2, 1])

    // 不同来源地址是另一位访客；同一浏览器在两个工作区的哈希不同
    expect(await visit(1, '/about/', CHROME, '198.51.100.9')).toBe(200)
    await vi.waitFor(async () => expect((await events(1)).length).toBe(3), { timeout: 10_000 })
    expect(await reportedVisitors(1)).toBe(3)
    const all = [...(await events(1)), ...(await events(2))].map((e) => e.visitor_hash)
    for (const hash of all) expect(hash).toMatch(/^[0-9a-f]{64}$/)
    const one = new Set((await events(1)).map((e) => e.visitor_hash))
    expect((await events(2)).some((e) => one.has(e.visitor_hash))).toBe(false)
  })
})
