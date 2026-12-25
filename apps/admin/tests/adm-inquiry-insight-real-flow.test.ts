// D1-09 / D1-10: a website inquiry sent through the storefront server shows company website, country, language, time zone
// and a reasoned quality level in the merchant inbox. Real migrations, real edge and admin database entries.
import { request as httpRequest } from 'node:http'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { listMerchantInboxInquiries, readMerchantInquiryDetail } from '@/server/merchant-inquiries-workbench'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import { createPlatformBackendRuntime } from '../../../packages/orchestration/src/index.ts'

// a path the admin type check does not follow: the storefront server is typed for Node, not for the admin's DOM build
const STOREFRONT_SERVER = new URL('../../storefront-worker/src/server-runtime.ts', import.meta.url).pathname
const uid = (n: number) => `d1090000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [TENANT_A, TENANT_B, OWNER_A, OWNER_B, VIEWER_A] = [uid(1), uid(2), uid(3), uid(4), uid(5)]

describe('D1-09 / D1-10 inquiry insight', () => {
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
          ($1, 'insight-a', 'Insight Alpha', '甲', 'MY', 'lighting', '1.0', 'ACTIVE'),
          ($2, 'insight-b', 'Insight Beta', '乙', 'VN', 'lighting', '1.0', 'ACTIVE')`,
        [TENANT_A, TENANT_B],
      )
      for (const [user, email, tenant, role] of [
        [OWNER_A, 'owner@insight-a.test', TENANT_A, 'OWNER'],
        [OWNER_B, 'owner@insight-b.test', TENANT_B, 'OWNER'],
        [VIEWER_A, 'viewer@insight-a.test', TENANT_A, 'VIEWER'],
      ]) {
        await tx.query('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $2)', [user, email])
        await tx.query(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')`, [tenant, user, role])
      }
      await tx.query(`INSERT INTO company_profile (tenant_id, target_markets) VALUES ($1, ARRAY['VN'])`, [TENANT_A])
    })
    const runtime = createPlatformBackendRuntime()
    host = runtime.siteEngine.allocatePlatformSubdomain(TENANT_A, 'insight-a')
    await runtime.siteEngine.publishStaticRelease({
      tenantId: TENANT_A,
      releaseId: 'rel-insight-1',
      trustLevel: 'T2',
      servingState: 'NORMAL',
      files: { 'index.html': { content: '<!doctype html><title>a</title>', contentType: 'text/html; charset=utf-8' } },
    })
    const { startStorefrontServer } = await import(/* @vite-ignore */ STOREFRONT_SERVER)
    server = await startStorefrontServer({ runtime, pgEdge: { edgeDb: createEntryDb(tdb.appDriver, 'edge') }, env: { APP_PROFILE: 'local' } })
  }, 180_000)

  afterAll(async () => {
    await server?.close()
    await tdb?.close()
    vi.unstubAllEnvs()
  }, 60_000)

  const submit = (n: number, body: Record<string, string>) =>
    new Promise<number>((resolve, reject) => {
      const payload = JSON.stringify({
        idempotencyKey: `insight-submission-${n}`,
        consent: { explicit: true, source: 'storefront_json' },
        'cf-turnstile-response': 'test-turnstile-pass',
        ...body,
      })
      const req = httpRequest(
        {
          host: '127.0.0.1',
          port: server.port,
          path: '/_api/inquiry',
          method: 'POST',
          headers: {
            host,
            origin: `https://${host}`,
            'content-type': 'application/json',
            'content-length': Buffer.byteLength(payload),
            'cf-ipcountry': 'VN',
          },
        },
        (res) => {
          res.resume()
          res.on('end', () => resolve(res.statusCode ?? 0))
        },
      )
      req.on('error', reject)
      req.end(payload)
    })

  const session = (userId: string, tenantId: string) => ({ userId, tenantId }) as Parameters<typeof listMerchantInboxInquiries>[1]

  it('derives them from the inquiry, per tenant, and hides the email domain from a read-only role', async () => {
    const serious = { buyerName: 'Lan', buyerEmail: 'lan@acme-build.vn', message: 'We need 500 pcs of 150W IP65 high bay lights. Please send your price.' }
    expect(await submit(1, serious)).toBe(202)
    expect(await submit(2, { buyerName: 'Joe', buyerEmail: 'joe@gmail.com', message: 'Hello, can you send me your catalog for the lights?' })).toBe(202)
    expect(await submit(3, { buyerName: 'Bot', buyerEmail: 'x@mailinator.com', message: 'Cheap SEO backlinks at http://a.test and http://b.test' })).toBe(202)

    const db = createEntryDb(tdb.appDriver, 'admin')
    const { items } = await listMerchantInboxInquiries(db, session(OWNER_A, TENANT_A))
    const of = (name: string) => items.find((i) => i.buyerName === name)?.insight
    expect(of('Lan')).toMatchObject({
      companyWebsite: 'https://acme-build.vn',
      country: 'VN',
      language: 'en',
      timeZone: 'Asia/Saigon',
      tier: 'HIGH_INTENT',
    })
    expect(of('Lan')?.reasons.map((r) => r.code)).toEqual(['quantity', 'specs', 'business_email', 'target_market'])
    expect(of('Joe')).toMatchObject({ companyWebsite: null, tier: 'NORMAL' })
    expect(of('Bot')).toMatchObject({ tier: 'SUSPICIOUS' })
    expect(of('Bot')?.reasons.map((r) => r.code)).toEqual(['disposable_email', 'many_links', 'promotion'])

    const id = items.find((i) => i.buyerName === 'Lan')?.id as string
    expect((await readMerchantInquiryDetail(db, session(OWNER_A, TENANT_A), id)).inquiry.insight).toEqual(of('Lan'))

    const readOnly = (await readMerchantInquiryDetail(db, session(VIEWER_A, TENANT_A), id)).inquiry.insight
    expect(readOnly.companyWebsite).toBeNull()
    expect(JSON.stringify(readOnly)).not.toContain('acme-build')

    expect((await listMerchantInboxInquiries(db, session(OWNER_B, TENANT_B))).items).toEqual([])
    await expect(readMerchantInquiryDetail(db, session(OWNER_B, TENANT_B), id)).rejects.toThrow('not found')
  })
})
