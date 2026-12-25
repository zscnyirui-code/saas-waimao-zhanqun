// G1-01：线上买家站记下产品浏览、语言切换、表单开始与各类点击；没选过或拒绝统计、爬虫、跨源与不认识的事件不记；两个工作区互不计入。
import { request } from 'node:http'
import path from 'node:path'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createPlatformBackendRuntime } from '../../../packages/orchestration/src/index.ts'

const id = (kind: string, n: number) => `d402000${kind}-0000-4000-8000-00000000000${n}`
const PRODUCT = 'd4020003-0000-4000-8000-000000000001'
const CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0 Safari/537.36'
// 按变量路径载入，后台的类型检查不展开买家站服务的源码。
const STOREFRONT_SERVER = path.resolve(__dirname, '../../storefront-worker/src/server-runtime.ts')
let fx: TestDb
let server: { port: number; close(): Promise<void> }
const hosts: string[] = []

const consent = (a: number) => `sp_buyer_consent=${encodeURIComponent(JSON.stringify({ v: 1, n: 1, a }))}`
const OPTED_IN = consent(1)
const call = (n: number, urlPath: string, headers: Record<string, string> = {}, body?: string) =>
  new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = request(
      {
        host: '127.0.0.1',
        port: server.port,
        path: urlPath,
        method: body === undefined ? 'GET' : 'POST',
        headers: { host: hosts[n - 1], 'user-agent': CHROME, cookie: OPTED_IN, ...headers },
      },
      (res) => {
        let text = ''
        res.on('data', (chunk) => {
          text += chunk
        })
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body: text }))
      },
    )
    req.on('error', reject)
    req.end(body)
  })
const click = (n: number, type: string, headers: Record<string, string> = {}) =>
  call(n, '/_api/events', { origin: `https://${hosts[n - 1]}`, ...headers }, JSON.stringify({ type, path: '/en/contact' }))
const stored = async (n: number) => {
  await new Promise((r) => setTimeout(r, 800))
  return fx.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (
      await tx.query<{ event_type: string; page_path: string; locale: string | null; product_id: string | null }>(
        `SELECT event_type, page_path, locale, product_id FROM analytics_event
          WHERE tenant_id = $1 AND event_type <> 'PAGE_VIEW' ORDER BY event_type, page_path`,
        [id('1', n)],
      )
    ).rows
  })
}

beforeAll(async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  fx = await createTestDb({ files: loadMigrations() })
  await fx.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    for (const n of [1, 2]) {
      await tx.query(
        "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES ($1,$2,'M','M','MY','lighting','1.0','ACTIVE')",
        [id('1', n), `events-${n}`],
      )
    }
  })
  // 产品浏览由库里的触发器按产品页地址认出产品（迁移 1216）。
  await fx.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query("INSERT INTO product(id,tenant_id,name_zh,slug) VALUES ($1,$2,'灯','lamp')", [PRODUCT, id('1', 1)])
  })
  const runtime = createPlatformBackendRuntime()
  // 人机验证走外部服务，这里固定放行。
  Object.assign(runtime.adapters.turnstile, { verifyToken: async () => ({ verified: true }) })
  const html = (lang: string, head = '') => ({
    content: `<!doctype html><html lang="${lang}"><head>${head}</head><body><p>ok</p></body></html>`,
    contentType: 'text/html; charset=utf-8',
  })
  for (const n of [1, 2]) {
    hosts.push(runtime.siteEngine.allocatePlatformSubdomain(id('1', n), `events-${n}`))
    await runtime.siteEngine.publishStaticRelease({
      tenantId: id('1', n),
      releaseId: `rel-events-${n}`,
      trustLevel: 'T2',
      files: {
        'index.html': html('en'),
        'products/lamp/index.html': html('en'),
        'zh-CN/index.html': html('zh-CN'),
      },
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

describe('buyer site events', () => {
  it('records one form submit per new inquiry, none for a resend or for a honeypot hit', async () => {
    const send = (extra: Record<string, string>, headers: Record<string, string> = {}) =>
      call(
        1,
        '/_api/inquiry',
        { 'content-type': 'application/x-www-form-urlencoded', referer: `https://${hosts[0]}/products/lamp`, origin: `https://${hosts[0]}`, ...headers },
        new URLSearchParams({
          name: 'Buyer',
          email: 'buyer@example.test',
          message: 'Please quote 100 pieces.',
          consent: 'on',
          'cf-turnstile-response': 'token-0001',
          ...extra,
        }).toString(),
      )
    // 同一份表单重发（同一个防重键）只入一条询盘，也只记一次。
    const once = { idempotencyKey: 'form-resend-000000001' }
    expect((await send(once)).status).toBe(202)
    expect((await send(once)).status).toBe(202)
    // 没选过或拒绝统计：询盘照常收下，不记事件。
    for (const [cookie, email] of [
      ['', 'undecided@example.test'],
      [consent(0), 'refused@example.test'],
    ] as const) {
      expect((await send({ email }, { cookie })).status).toBe(202)
    }
    expect((await send({ honeypot: 'https://spam.example', email: 'bot@example.test' })).status).toBe(202)
    expect((await stored(1)).filter((e) => e.event_type === 'FORM_SUBMIT')).toEqual([
      { event_type: 'FORM_SUBMIT', page_path: '/products/lamp', locale: null, product_id: null },
    ])
  })

  it('records one product view and a language switch, and adds the click script to pages', async () => {
    const page = await call(1, '/products/lamp')
    expect(page.status).toBe(200)
    expect(page.body).toContain('<script src="/_api/events.js" defer></script>')
    expect((await call(1, '/_api/events.js')).body).toContain('sendBeacon')
    await call(1, '/zh-CN', { referer: `https://${hosts[0]}/` })
    await call(1, '/', { referer: 'https://elsewhere.example/zh-CN' })
    expect((await stored(1)).filter((e) => e.event_type !== 'FORM_SUBMIT')).toEqual([
      { event_type: 'LOCALE_SWITCH', page_path: '/zh-CN', locale: 'zh-CN', product_id: null },
      { event_type: 'PRODUCT_VIEW', page_path: '/products/lamp', locale: null, product_id: PRODUCT },
    ])
    expect(await stored(2)).toEqual([])
  })

  it('records form start and clicks, but not without opt-in, nor for crawlers, other origins or unknown types', async () => {
    for (const type of ['FORM_START', 'WHATSAPP_CLICK', 'EMAIL_CLICK', 'PHONE_CLICK']) expect((await click(2, type)).status).toBe(204)
    await click(2, 'EMAIL_CLICK', { cookie: consent(0) })
    await click(2, 'EMAIL_CLICK', { cookie: '' })
    await click(2, 'EMAIL_CLICK', { cookie: 'sp_buyer_consent=broken' })
    await click(2, 'EMAIL_CLICK', { 'user-agent': 'curl/8.0' })
    await click(2, 'FORM_SUBMIT')
    expect((await click(2, 'EMAIL_CLICK', { origin: 'https://elsewhere.example' })).status).toBe(403)
    expect((await stored(2)).map((e) => e.event_type)).toEqual(['EMAIL_CLICK', 'FORM_START', 'PHONE_CLICK', 'WHATSAPP_CLICK'])
  })
})
