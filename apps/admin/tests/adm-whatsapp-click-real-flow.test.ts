// D1-11: a WhatsApp click on the published site is stored for that workspace and shown in its inbox section, not as an
// inquiry. Real storefront server, migrations, edge and admin database entries.
import { request as httpRequest, type IncomingHttpHeaders } from 'node:http'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { listMerchantInboxInquiries } from '@/server/merchant-inquiries-workbench'
import { readWhatsappClicks } from '@/server/whatsapp-clicks'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import { createPlatformBackendRuntime } from '../../../packages/orchestration/src/index.ts'

// a path the admin type check does not follow: the storefront server is typed for Node, not for the admin's DOM build
const STOREFRONT_SERVER = new URL('../../storefront-worker/src/server-runtime.ts', import.meta.url).pathname
const uid = (n: number) => `d1110000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [TENANT_A, TENANT_B, OWNER_A, OWNER_B] = [uid(1), uid(2), uid(3), uid(4)]
const BROWSER = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Safari/605.1.15'
const CHAT_PAGE = '<!doctype html><body><a href="https://wa.me/8613800000000">Chat on WhatsApp</a></body>'

describe('D1-11 WhatsApp click', () => {
  let tdb: TestDb
  let server: { port: number; close(): Promise<void> }
  let host = ''

  beforeAll(async () => {
    vi.stubEnv('APP_PROFILE', 'local')
    tdb = await createTestDb()
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES
          ($1, 'wa-a', 'Wa Alpha', '甲', 'MY', 'lighting', '1.0', 'ACTIVE'),
          ($2, 'wa-b', 'Wa Beta', '乙', 'VN', 'lighting', '1.0', 'ACTIVE')`,
        [TENANT_A, TENANT_B],
      )
      for (const [user, email, tenant] of [
        [OWNER_A, 'owner@wa-a.test', TENANT_A],
        [OWNER_B, 'owner@wa-b.test', TENANT_B],
      ]) {
        await tx.query('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $2)', [user, email])
        await tx.query(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')`, [tenant, user])
      }
    })
    const runtime = createPlatformBackendRuntime()
    host = runtime.siteEngine.allocatePlatformSubdomain(TENANT_A, 'wa-a')
    const html = (content: string) => ({ content, contentType: 'text/html; charset=utf-8' })
    await runtime.siteEngine.publishStaticRelease({
      tenantId: TENANT_A,
      releaseId: 'rel-wa-1',
      trustLevel: 'T2',
      servingState: 'NORMAL',
      files: { 'index.html': html(CHAT_PAGE), 'about/index.html': html('<body><a href="https://wa.me/?text=x">Share</a></body>') },
    })
    const { startStorefrontServer } = await import(/* @vite-ignore */ STOREFRONT_SERVER)
    server = await startStorefrontServer({ runtime, pgEdge: { edgeDb: createEntryDb(tdb.appDriver, 'edge') }, env: { APP_PROFILE: 'local' } })
  }, 180_000)

  afterAll(async () => {
    await server?.close()
    await tdb?.close()
    vi.unstubAllEnvs()
  }, 60_000)

  const call = (path: string, headers: IncomingHttpHeaders = {}, body?: string) =>
    new Promise<{ status: number; text: string }>((resolve, reject) => {
      const req = httpRequest(
        { host: '127.0.0.1', port: server.port, path, method: body === undefined ? 'GET' : 'POST', headers: { host, 'user-agent': BROWSER, ...headers } },
        (res) => {
          let text = ''
          res.on('data', (chunk) => {
            text += chunk
          })
          res.on('end', () => resolve({ status: res.statusCode ?? 0, text }))
        },
      )
      req.on('error', reject)
      req.end(body)
    })

  it('records a buyer click for that workspace only, without crawlers, and never as an inquiry', async () => {
    const page = (await call('/')).text
    expect(page).toContain('<a href="https://wa.me/8613800000000">')
    expect(page).toContain('<script src="/_api/wa.js" defer></script>')
    expect((await call('/about/')).text).not.toContain('/_api/wa.js')
    expect((await call('/_api/wa.js')).text).toContain("sendBeacon('/_api/wa-click'")

    const click = (headers: IncomingHttpHeaders = {}) => call('/_api/wa-click', { origin: `https://${host}`, 'cf-ipcountry': 'DE', ...headers }, '/')
    expect((await click()).status).toBe(204)
    expect((await click({ 'user-agent': 'Googlebot/2.1' })).status).toBe(204)
    expect((await click({ origin: 'https://elsewhere.test' })).status).toBe(403)

    const db = createEntryDb(tdb.appDriver, 'admin')
    const session = (userId: string, tenantId: string) => ({ userId, tenantId }) as Parameters<typeof readWhatsappClicks>[1]
    const mine = await readWhatsappClicks(db, session(OWNER_A, TENANT_A))
    expect(mine.total).toBe(1)
    expect(mine.latest[0]).toMatchObject({ pagePath: '/', country: 'DE' })
    expect(await readWhatsappClicks(db, session(OWNER_B, TENANT_B))).toEqual({ total: 0, latest: [] })
    expect((await listMerchantInboxInquiries(db, session(OWNER_A, TENANT_A))).items).toEqual([])
  })
})
