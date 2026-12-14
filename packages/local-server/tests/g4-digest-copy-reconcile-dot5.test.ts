// G2-01/02, G4-01/05. Real local storefront events → admin RPC. The test passes
// the resulting digest verbatim to the document renderer, not a scheduler or sender.
import { randomUUID } from 'node:crypto'
import { afterEach, expect, it, vi } from 'vitest'
import { createTransactionalDocsEngine } from '../../transactional-docs/src/index.ts'
import { createLocalPlatformCluster } from '../src/index.ts'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('普通联系表单与社媒访问按七日总量对账，中文和英文草稿都不把社媒访问写成社媒询盘', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const outside = vi.fn((): never => {
    throw new Error('Expected in-process requests only')
  })
  vi.stubGlobal('fetch', outside)
  let now = '2026-12-01T10:00:00Z'
  const adminHost = 'admin.example.test'
  const cluster = createLocalPlatformCluster({ now: () => new Date(now), hosts: { adminHost } })
  const { adapters, tenancy, modelGateway, growthOps } = cluster.runtime
  expect(adapters.edgeKv.impl).toBe('builtin')
  expect(adapters.mail.sandbox).toBe(true)
  expect(adapters.turnstile.sandbox).toBe(true)
  vi.spyOn(modelGateway, 'invoke').mockImplementation(outside)
  const ip = '192.0.2.18'
  const otp = await tenancy.requestLoginOtp({ ip, email: 'owner@digest.example.test' })
  const { tenant, owner } = await tenancy.registerWithOtp({
    ip,
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly ?? '',
    userId: 'fixture-owner',
    tenantName: 'Fixture Lighting',
    tenantSlug: 'digest-lights',
    idempotencyKey: 'digest-owner',
  })
  const tenantId = tenant.id
  const session = randomUUID()
  cluster.registerAdminBearerToken(session, { tenantId, userId: owner.userId, locale: 'en' })
  const hostname = 'digest-lights.sites.neutral-host.test'
  await adapters.edgeKv.putRoute({ hostname, tenantId, releaseId: 'local-digest', storagePrefix: 'local-digest/' })

  async function rpc<T>(name: 'analytics.weeklyDigest' | 'inquiries.list') {
    const response = await cluster.fetch(
      new Request(`https://${adminHost}/api/rpc/${name}`, {
        method: 'POST',
        headers: { authorization: 'Bearer ' + session, 'content-type': 'application/json' },
        body: '{}',
      }),
    )
    expect(response.status, name).toBe(200)
    const result = (await response.json()) as { ok: boolean; data: T }
    expect(result.ok, name).toBe(true)
    return result.data
  }

  async function visit(pathname: string, socialPostId?: string) {
    const response = await cluster.fetch(
      new Request(`https://${hostname}/_api/pageview`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'user-agent': 'Mozilla/5.0' },
        body: JSON.stringify({ pathname, socialPostId }),
      }),
    )
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ counted: true })
  }

  async function contact(label: string) {
    const email = label + '@buyer.example.test'
    await adapters.mail.addSuppression(tenantId, email)
    const body = new FormData()
    body.set('name', 'Sample ' + label)
    body.set('email', email)
    body.set('message', `Please send a specification sheet for the ${label} light.`)
    body.set('consent', 'on')
    body.set('idempotencyKey', randomUUID())
    body.set('cf-turnstile-response', 'test-turnstile-pass')
    const response = await cluster.fetch(
      new Request(`https://${hostname}/_api/inquiry`, { method: 'POST', body, headers: { 'cf-connecting-ip': '198.51.100.51' } }),
    )
    expect(response.status).toBe(201)
    const receipt = (await response.json()) as { inquiryId: string }
    expect(receipt).toMatchObject({ inquiryId: expect.any(String), status: 'NEW', deduplicated: false })
    return receipt.inquiryId
  }

  const docs = createTransactionalDocsEngine()
  async function weekly(totalVisits: number, totalInquiries: number, socialAttributedVisits: number, conversionRateBps: number, percent: string) {
    const digest = await rpc<ReturnType<typeof growthOps.buildWeeklyDigest>>('analytics.weeklyDigest')
    const snapshot = { tenantId, totalVisits, totalInquiries, socialAttributedVisits, socialAttributedInquiries: 0, botFilteredCount: 0, conversionRateBps }
    expect(digest).toStrictEqual(snapshot)
    const payload = { kind: 'WEEKLY_BUSINESS_DIGEST', companyName: tenant.name, digest } as const
    for (const locale of ['zh-CN', 'en'] as const) {
      const { subject, textBody, htmlBody } = docs.renderMerchantNotification(locale, payload)
      const zh = locale === 'zh-CN'
      expect(subject).toContain(zh ? `本周有效访问 ${totalVisits} 次 · 询盘 ${totalInquiries} 条` : `${totalVisits} visits & ${totalInquiries} inquiries`)
      expect(htmlBody).toContain(`lang="${locale}"`)
      for (const body of [textBody, htmlBody.replace(/<[^>]+>/g, '')]) {
        expect(body).toContain(zh ? `有效访客访问量：${totalVisits}` : `Total Human Visits: ${totalVisits}`)
        expect(body).toContain(
          zh ? `买家询盘总量：${totalInquiries}（转化率 ${percent}）` : `Total Buyer Inquiries: ${totalInquiries} (Conversion rate: ${percent})`,
        )
        expect(body).toContain(zh ? `社媒归因访问量：${socialAttributedVisits}` : `Social Attributed Visits: ${socialAttributedVisits}`)
        expect(body).toContain(zh ? '社媒归因询盘：0' : 'Social Attributed Inquiries: 0')
      }
      expect(digest).toStrictEqual(snapshot)
    }
  }

  for (const page of ['/', '/lamps', '/projects']) await visit(page, 'lighting-showcase')
  await visit('/contact')
  const desk = await contact('desk')
  await weekly(4, 1, 3, 2500, '25.00%')
  now = '2026-12-02T10:00:00Z'
  await visit('/lamps', 'desk-showcase')
  await visit('/catalog')
  await visit('/contact')
  const wall = await contact('wall')
  expect(wall).not.toBe(desk)
  // 2 / 7 rounds to 28.57%, not the average of the daily rates (25% and 33.33%).
  now = '2026-12-07T23:59:59.999Z'
  await weekly(7, 2, 4, 2857, '28.57%')
  now = '2026-12-08T00:00:00Z'
  await weekly(3, 1, 1, 3333, '33.33%')
  now = '2026-12-09T00:00:00Z'
  await weekly(0, 0, 0, 0, '0.00%')
  const inbox = await rpc<{ id: string }[]>('inquiries.list')
  expect(inbox.map((row) => row.id).sort()).toEqual([desk, wall].sort())
  expect(adapters.mail.listInboxForTenant(tenantId)).toHaveLength(0)
  expect(outside).not.toHaveBeenCalled()
})
