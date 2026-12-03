import type { FactRecord } from '@platform/core'
import { fromMajor } from '@platform/core'
import { createPlatformBackendRuntime, type PlatformBackendRuntime } from '@platform/orchestration'
import { describe, expect, it } from 'vitest'
import { createStorefrontWorker } from '../src/index.ts'

const WEBHOOK_API_DOMAIN = 'api.platform.test'
const ADMIN_CONTROL_DOMAIN = 'admin.example.test'

function createWorkerHarness(initialIso = '2026-11-28T05:00:00.000Z') {
  let currentMs = Date.parse(initialIso)
  const runtime: PlatformBackendRuntime = createPlatformBackendRuntime({
    now: () => new Date(currentMs),
  })
  const worker = createStorefrontWorker({
    runtime,
    webhookApiDomain: WEBHOOK_API_DOMAIN,
    adminControlPlaneDomain: ADMIN_CONTROL_DOMAIN,
    nowMs: () => currentMs,
  })
  const advanceMs = (ms: number) => {
    currentMs += ms
  }
  return {
    runtime,
    worker,
    advanceMs,
    nowMs: () => currentMs,
    nowIso: () => new Date(currentMs).toISOString(),
  }
}

async function setupTenantWithSite(
  harness: ReturnType<typeof createWorkerHarness>,
  opts: {
    userId: string
    email: string
    tenantName: string
    tenantSlug: string
    subdomainLabel: string
    promoteToT2?: boolean
  },
) {
  const { runtime } = harness
  const otp = await runtime.tenancy.requestLoginOtp({
    email: opts.email,
    ip: '203.0.113.10',
  })
  const reg = await runtime.tenancy.registerWithOtp({
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly ?? '',
    userId: opts.userId,
    tenantName: opts.tenantName,
    tenantSlug: opts.tenantSlug,
    idempotencyKey: `test-reg-${opts.tenantSlug}-${opts.userId}`,
    ip: '203.0.113.10',
  })

  let ownerCtx = runtime.tenancy.switchTenantContext({
    userId: opts.userId,
    targetTenantId: reg.tenant.id,
    requestId: `test-req-${opts.userId}`,
  })

  if (opts.promoteToT2) {
    await runtime.wallet.topup({
      tenantId: reg.tenant.id,
      amount: fromMajor('50.00', 'USD'),
      channel: 'AIRWALLEX',
      idempotencyKey: `test-topup-${opts.tenantSlug}`,
    })
    runtime.tenancy.markFirstTopupCompleted(reg.tenant.id)
    const kybCase = await runtime.tenancy.submitKybCase(ownerCtx, {
      registrationCountry: 'MY',
      registrationNumber: `202601-${opts.tenantSlug}`,
      legalName: `${opts.tenantName} Sdn Bhd`,
      legalRepresentative: 'Tan Mei Ling',
      registeredAddress: '10 Jalan Sultan, Kuala Lumpur',
      operatingAddress: '10 Jalan Sultan, Kuala Lumpur',
      beneficialOwners: [{ name: 'Tan Mei Ling', nationality: 'MY', residencyCountry: 'MY', ownershipPercent: 100 }],
      documents: [
        {
          docKind: 'BUSINESS_REGISTRATION',
          encryptedStorageKey: `enc/kyb/${opts.tenantSlug}.pdf`,
          retainUntilIso: '2031-11-28T00:00:00.000Z',
        },
      ],
      domainOrCorporateEmailVerified: true,
      idempotencyKey: `test-kyb-${opts.tenantSlug}`,
    })
    await runtime.tenancy.reviewKybCaseByStaff({
      staffId: 'test-staff-reviewer',
      staffRole: 'REVIEWER',
      tenantId: reg.tenant.id,
      caseId: kybCase.id,
      decision: 'APPROVE_T2',
      reason: 'Verified for storefront and online payment acceptance test',
    })
    ownerCtx = runtime.tenancy.switchTenantContext({
      userId: opts.userId,
      targetTenantId: reg.tenant.id,
      requestId: `test-req-t2-${opts.userId}`,
    })
  }

  const fqdn = runtime.siteEngine.allocatePlatformSubdomain(reg.tenant.id, opts.subdomainLabel)
  const trustLevel = runtime.tenancy.getTenant(reg.tenant.id)?.trustLevel ?? 'T0'
  const baseUrl = `https://${fqdn}`
  const robotsTxt = runtime.siteEngine.buildRobotsTxt({
    baseUrl,
    trustLevel,
    servingState: 'NORMAL',
  })
  const sitemapXml = runtime.siteEngine.buildSitemapXml(baseUrl, [{ path: '/', lastModDate: '2026-11-28' }])

  await runtime.siteEngine.publishStaticRelease({
    tenantId: reg.tenant.id,
    releaseId: 'rel-live-v1',
    trustLevel,
    servingState: 'NORMAL',
    files: {
      'index.html': {
        content: `<!doctype html><html><head><meta charset="utf-8"><title>${opts.tenantName}</title></head><body><h1>${opts.tenantName}</h1></body></html>`,
        contentType: 'text/html; charset=utf-8',
      },
      'robots.txt': {
        content: robotsTxt,
        contentType: 'text/plain; charset=utf-8',
      },
      'sitemap.xml': {
        content: sitemapXml,
        contentType: 'application/xml; charset=utf-8',
      },
    },
  })

  return { tenant: reg.tenant, ownerCtx, fqdn, trustLevel }
}

async function confirmSampleProductFact(runtime: PlatformBackendRuntime, tenantId: string, userId: string, confirmedAtIso: string): Promise<FactRecord> {
  const draft = await runtime.catalogFacts.createCandidateFact({
    tenantId,
    actor: { type: 'AI', id: 'intake.extract' },
    subjectType: 'PRODUCT',
    subjectId: 'prod-led-150',
    attributeKey: 'ip_rating',
    value: { t: 'text', text: 'IP66 waterproof rating, 150W, 21000 lm output' },
    sourceKind: 'MERCHANT_INPUT',
  })
  const { confirmed } = await runtime.catalogFacts.confirmFact({
    tenantId,
    actor: { type: 'USER', id: userId },
    factId: draft.id,
    confirmedAtIso,
  })
  return confirmed
}

describe('@platform/storefront-worker 边缘 Fetch 网关与外部 Webhook 验收套件', () => {
  it('[C7] 托管已发布静态首页返回完整安全响应头，且即使携带 Cookie 请求也绝不下发身份 Set-Cookie', async () => {
    const harness = createWorkerHarness()
    const { fqdn } = await setupTenantWithSite(harness, {
      userId: 'u-lumina-owner',
      email: 'owner@lumina-lighting.test',
      tenantName: 'Lumina Industrial Lighting',
      tenantSlug: 'lumina-c7-home',
      subdomainLabel: 'lumina',
    })

    const res = await harness.worker.fetch(
      new Request(`https://${fqdn}/`, {
        method: 'GET',
        headers: {
          cookie: 'session_id=test-cookie; auth_token=test-auth',
        },
      }),
    )

    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toContain('text/html')
    expect(res.headers.get('content-security-policy')).toBeTruthy()
    expect(res.headers.get('strict-transport-security')).toBeTruthy()
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
    expect(res.headers.get('set-cookie')).toBeNull()
    const html = await res.text()
    expect(html).toContain('Lumina Industrial Lighting')
  })

  it('[C7] 拒绝在管理控制面域名 adminControlPlaneDomain 上访问买家页面或 /_api/* 接口', async () => {
    const harness = createWorkerHarness()
    await setupTenantWithSite(harness, {
      userId: 'u-admin-iso',
      email: 'owner@admin-iso.test',
      tenantName: 'Admin Isolation Co',
      tenantSlug: 'admin-iso',
      subdomainLabel: 'lumina-iso',
    })

    const pageRes = await harness.worker.fetch(new Request(`https://${ADMIN_CONTROL_DOMAIN}/`, { method: 'GET' }))
    expect([400, 403]).toContain(pageRes.status)

    const apiRes = await harness.worker.fetch(
      new Request(`https://${ADMIN_CONTROL_DOMAIN}/_api/inquiry`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ buyerName: 'Buyer' }),
      }),
    )
    expect([400, 403]).toContain(apiRes.status)
  })

  it('[C7] T0 租户请求 GET /robots.txt 返回 Disallow: /，且 GET /sitemap.xml 返回有效站点地图', async () => {
    const harness = createWorkerHarness()
    const { fqdn } = await setupTenantWithSite(harness, {
      userId: 'u-t0-seo',
      email: 'owner@t0-seo.test',
      tenantName: 'T0 Lighting Co',
      tenantSlug: 't0-seo',
      subdomainLabel: 'lumina-t0',
    })

    const robotsRes = await harness.worker.fetch(new Request(`https://${fqdn}/robots.txt`, { method: 'GET' }))
    expect(robotsRes.status).toBe(200)
    expect(robotsRes.headers.get('set-cookie')).toBeNull()
    const robotsText = await robotsRes.text()
    expect(robotsText).toContain('Disallow: /')

    const sitemapRes = await harness.worker.fetch(new Request(`https://${fqdn}/sitemap.xml`, { method: 'GET' }))
    expect(sitemapRes.status).toBe(200)
    expect(sitemapRes.headers.get('set-cookie')).toBeNull()
    const sitemapXml = await sitemapRes.text()
    expect(sitemapXml).toContain('<urlset')
    expect(sitemapXml).toContain(`https://${fqdn}/`)
  })

  it('[C7] 冻结租户（FROZEN_ABUSE）访问返回中性停用响应且不泄露内部原因', async () => {
    const harness = createWorkerHarness()
    const { tenant, fqdn } = await setupTenantWithSite(harness, {
      userId: 'u-frozen-owner',
      email: 'owner@frozen-site.test',
      tenantName: 'Frozen Site Co',
      tenantSlug: 'frozen-site',
      subdomainLabel: 'lumina-frozen',
    })

    harness.runtime.siteEngine.setServingState(tenant.id, 'FROZEN_ABUSE')

    const res = await harness.worker.fetch(new Request(`https://${fqdn}/`, { method: 'GET' }))
    expect([403, 404, 410, 451, 503]).toContain(res.status)
    expect(res.headers.get('set-cookie')).toBeNull()
    const body = await res.text()
    expect(body).not.toContain('FROZEN_ABUSE')
    expect(body).not.toContain(tenant.id)
  })

  it('[C7] 带合法签名预览令牌请求草稿返回草稿内容与 x-robots-tag: noindex，篡改令牌被拒绝', async () => {
    const harness = createWorkerHarness()
    const { tenant, fqdn, trustLevel } = await setupTenantWithSite(harness, {
      userId: 'u-preview-owner',
      email: 'owner@preview-site.test',
      tenantName: 'Preview Site Co',
      tenantSlug: 'preview-site',
      subdomainLabel: 'lumina-preview',
    })

    await harness.runtime.siteEngine.publishStaticRelease({
      tenantId: tenant.id,
      releaseId: 'rel-draft-v2',
      trustLevel,
      servingState: 'NORMAL',
      files: {
        'index.html': {
          content: '<!doctype html><html><body><h1>Draft Preview V2</h1></body></html>',
          contentType: 'text/html; charset=utf-8',
        },
      },
    })
    await harness.runtime.siteEngine.publishStaticRelease({
      tenantId: tenant.id,
      releaseId: 'rel-live-v1',
      trustLevel,
      servingState: 'NORMAL',
      files: {
        'index.html': {
          content: '<!doctype html><html><body><h1>Live V1</h1></body></html>',
          contentType: 'text/html; charset=utf-8',
        },
      },
    })

    const previewToken = harness.runtime.siteEngine.createSignedPreviewToken({
      tenantId: tenant.id,
      releaseId: 'rel-draft-v2',
      expiresAtMs: harness.nowMs() + 600_000,
    })

    const okRes = await harness.worker.fetch(new Request(`https://${fqdn}/?preview=${encodeURIComponent(previewToken)}`, { method: 'GET' }))
    expect(okRes.status).toBe(200)
    expect(okRes.headers.get('x-robots-tag')?.toLowerCase()).toContain('noindex')
    expect(okRes.headers.get('set-cookie')).toBeNull()
    expect(await okRes.text()).toContain('Draft Preview V2')

    const tamperedRes = await harness.worker.fetch(new Request(`https://${fqdn}/?preview=${encodeURIComponent(`${previewToken}tampered`)}`, { method: 'GET' }))
    expect([400, 401, 403]).toContain(tamperedRes.status)
  })

  it('[C7] 未绑定或未知站点域名返回 HTTP 404', async () => {
    const harness = createWorkerHarness()
    const res = await harness.worker.fetch(new Request('https://unknown-tenant.sites.neutral-host.test/', { method: 'GET' }))
    expect(res.status).toBe(404)
    expect(res.headers.get('set-cookie')).toBeNull()
  })

  it('[D1] 同域 POST /_api/inquiry 按 Host 解析租户、保留 cf-ipcountry、剥离完整 IP 且不下发 Set-Cookie', async () => {
    const harness = createWorkerHarness()
    const { ownerCtx, fqdn } = await setupTenantWithSite(harness, {
      userId: 'u-d1-owner',
      email: 'owner@d1-lumina.test',
      tenantName: 'D1 Lumina Co',
      tenantSlug: 'd1-lumina',
      subdomainLabel: 'lumina-d1',
    })

    const res = await harness.worker.fetch(
      new Request(`https://${fqdn}/_api/inquiry`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-forwarded-for': '203.0.113.8',
          'cf-ipcountry': 'DE',
        },
        body: JSON.stringify({
          idempotencyKey: 'test-inq-d1-001',
          entryKind: 'CONTACT_FORM',
          buyerName: 'Hans Mueller',
          buyerEmail: 'hans@mueller-lighting.de',
          companyName: 'Mueller Lighting GmbH',
          message: 'Please send datasheet and FOB quote for 500 units of 150W highbay LED.',
          requestedQuantity: 500,
          turnstileVerified: true,
        }),
      }),
    )

    expect([200, 201]).toContain(res.status)
    expect(res.headers.get('set-cookie')).toBeNull()
    const payload = (await res.json()) as { inquiryId: string; deduplicated: boolean }
    expect(typeof payload.inquiryId).toBe('string')
    expect(payload.inquiryId.length).toBeGreaterThan(0)
    expect(payload.deduplicated).toBe(false)

    const inbox = harness.runtime.crmInquiries.listMerchantInquiries(ownerCtx)
    expect(inbox).toHaveLength(1)
    expect(inbox[0]?.id).toBe(payload.inquiryId)
    expect(inbox[0]?.buyerCountry).toBe('DE')
    expect(JSON.stringify(inbox)).not.toContain('203.0.113.8')
  })

  it('[D1] 相同 idempotencyKey 重放 POST /_api/inquiry 返回 deduplicated: true 且收件箱仅保留 1 条记录', async () => {
    const harness = createWorkerHarness()
    const { ownerCtx, fqdn } = await setupTenantWithSite(harness, {
      userId: 'u-d1-idem',
      email: 'owner@d1-idem.test',
      tenantName: 'D1 Idem Co',
      tenantSlug: 'd1-idem',
      subdomainLabel: 'lumina-idem',
    })

    const makeReq = () =>
      new Request(`https://${fqdn}/_api/inquiry`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-forwarded-for': '203.0.113.9',
          'cf-ipcountry': 'FR',
        },
        body: JSON.stringify({
          idempotencyKey: 'test-inq-idem-same',
          entryKind: 'QUOTE_FORM',
          buyerName: 'Claire Dupont',
          buyerEmail: 'claire@dupont-elec.fr',
          message: 'Requesting sample delivery schedule for waterproof fixtures.',
          turnstileVerified: true,
        }),
      })

    const firstRes = await harness.worker.fetch(makeReq())
    expect([200, 201]).toContain(firstRes.status)
    const firstBody = (await firstRes.json()) as { inquiryId: string; deduplicated: boolean }
    expect(firstBody.deduplicated).toBe(false)

    const secondRes = await harness.worker.fetch(makeReq())
    expect([200, 201]).toContain(secondRes.status)
    const secondBody = (await secondRes.json()) as { inquiryId: string; deduplicated: boolean }
    expect(secondBody.deduplicated).toBe(true)
    expect(secondBody.inquiryId).toBe(firstBody.inquiryId)

    expect(harness.runtime.crmInquiries.listMerchantInquiries(ownerCtx)).toHaveLength(1)
  })

  it('[D1] 请求体伪造其他租户 tenantId 时绝不写入目标外租户收件箱（租户以 Host 为准）', async () => {
    const harness = createWorkerHarness()
    const siteA = await setupTenantWithSite(harness, {
      userId: 'u-tenant-a',
      email: 'owner-a@tenant-a.test',
      tenantName: 'Tenant A Lighting',
      tenantSlug: 'tenant-a-inq',
      subdomainLabel: 'lumina-a',
    })
    const siteB = await setupTenantWithSite(harness, {
      userId: 'u-tenant-b',
      email: 'owner-b@tenant-b.test',
      tenantName: 'Tenant B Lighting',
      tenantSlug: 'tenant-b-inq',
      subdomainLabel: 'lumina-b',
    })

    const res = await harness.worker.fetch(
      new Request(`https://${siteA.fqdn}/_api/inquiry`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-forwarded-for': '203.0.113.21',
          'cf-ipcountry': 'NL',
        },
        body: JSON.stringify({
          tenantId: siteB.tenant.id,
          idempotencyKey: 'test-inq-cross-tenant',
          entryKind: 'CONTACT_FORM',
          buyerName: 'Jan De Vries',
          buyerEmail: 'jan@devries.nl',
          message: 'Cross tenant spoof test inquiry.',
          turnstileVerified: true,
        }),
      }),
    )

    expect(res.status).not.toBe(500)
    expect(harness.runtime.crmInquiries.listMerchantInquiries(siteB.ownerCtx)).toHaveLength(0)
    if (res.status === 200 || res.status === 201) {
      expect(harness.runtime.crmInquiries.listMerchantInquiries(siteA.ownerCtx)).toHaveLength(1)
    } else {
      expect([400, 403, 422]).toContain(res.status)
    }
  })

  it('[D1] turnstileVerified 为 false 时拒绝询盘并返回 400/403/422 错误码 JSON', async () => {
    const harness = createWorkerHarness()
    const { ownerCtx, fqdn } = await setupTenantWithSite(harness, {
      userId: 'u-turnstile',
      email: 'owner@turnstile.test',
      tenantName: 'Turnstile Guard Co',
      tenantSlug: 'turnstile-guard',
      subdomainLabel: 'lumina-ts',
    })

    const res = await harness.worker.fetch(
      new Request(`https://${fqdn}/_api/inquiry`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-forwarded-for': '203.0.113.15',
          'cf-ipcountry': 'US',
        },
        body: JSON.stringify({
          idempotencyKey: 'test-inq-bot-001',
          entryKind: 'CONTACT_FORM',
          buyerName: 'Bot Sender',
          buyerEmail: 'bot@example.com',
          message: 'Automated submission without turnstile.',
          turnstileVerified: false,
        }),
      }),
    )

    expect([400, 403, 422]).toContain(res.status)
    expect(res.headers.get('set-cookie')).toBeNull()
    const errBody = (await res.json()) as Record<string, unknown>
    expect(typeof (errBody.code ?? errBody.error)).toBe('string')
    expect(harness.runtime.crmInquiries.listMerchantInquiries(ownerCtx)).toHaveLength(0)
  })

  it('[D1] 超过 maxJsonBodyBytes 大小限制的请求返回 HTTP 413 或 400', async () => {
    const harness = createWorkerHarness()
    const { fqdn } = await setupTenantWithSite(harness, {
      userId: 'u-body-limit',
      email: 'owner@body-limit.test',
      tenantName: 'Body Limit Co',
      tenantSlug: 'body-limit',
      subdomainLabel: 'lumina-limit',
    })

    const oversizedMessage = 'a'.repeat(300 * 1024)
    const res = await harness.worker.fetch(
      new Request(`https://${fqdn}/_api/inquiry`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-forwarded-for': '203.0.113.16',
          'cf-ipcountry': 'US',
        },
        body: JSON.stringify({
          idempotencyKey: 'test-inq-oversized',
          entryKind: 'CONTACT_FORM',
          buyerName: 'Heavy Payload',
          buyerEmail: 'buyer@heavy.test',
          message: oversizedMessage,
          turnstileVerified: true,
        }),
      }),
    )

    expect([400, 413]).toContain(res.status)
  })

  it('[G1] 正常浏览器 UA 上报 POST /_api/pageview 返回 counted: true 且无 Set-Cookie', async () => {
    const harness = createWorkerHarness()
    const { tenant, fqdn } = await setupTenantWithSite(harness, {
      userId: 'u-g1-browser',
      email: 'owner@g1-browser.test',
      tenantName: 'G1 Browser Co',
      tenantSlug: 'g1-browser',
      subdomainLabel: 'lumina-g1',
    })

    const res = await harness.worker.fetch(
      new Request(`https://${fqdn}/_api/pageview`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36',
          'cf-ipcountry': 'GB',
        },
        body: JSON.stringify({
          pathname: '/',
          referrerHost: 'google.com',
        }),
      }),
    )

    expect([200, 204]).toContain(res.status)
    expect(res.headers.get('set-cookie')).toBeNull()
    if (res.status === 200) {
      const body = (await res.json()) as { counted: boolean }
      expect(body.counted).toBe(true)
    }
    expect(harness.runtime.growthOps.buildWeeklyDigest(tenant.id).totalVisits).toBe(1)
  })

  it('[G1] 爬虫 UA（Googlebot/2.1）上报 POST /_api/pageview 过滤计数，使 totalVisits 精确只增 1', async () => {
    const harness = createWorkerHarness()
    const { tenant, fqdn } = await setupTenantWithSite(harness, {
      userId: 'u-g1-bot',
      email: 'owner@g1-bot.test',
      tenantName: 'G1 Bot Filter Co',
      tenantSlug: 'g1-bot',
      subdomainLabel: 'lumina-g1-bot',
    })

    const browserRes = await harness.worker.fetch(
      new Request(`https://${fqdn}/_api/pageview`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Firefox/128.0',
        },
        body: JSON.stringify({ pathname: '/products' }),
      }),
    )
    expect([200, 204]).toContain(browserRes.status)

    const botRes = await harness.worker.fetch(
      new Request(`https://${fqdn}/_api/pageview`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'user-agent': 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
        },
        body: JSON.stringify({ pathname: '/products' }),
      }),
    )

    expect([200, 204]).toContain(botRes.status)
    expect(botRes.headers.get('set-cookie')).toBeNull()
    if (botRes.status === 200) {
      const botBody = (await botRes.json()) as { counted: boolean }
      expect(botBody.counted).toBe(false)
    }

    const digest = harness.runtime.growthOps.buildWeeklyDigest(tenant.id)
    expect(digest.totalVisits).toBe(1)
    expect(digest.botFilteredCount).toBe(1)
  })

  it('[D5] POST /_api/chat 普通产品咨询返回 HTTP 200 且带欧盟 AI 法披露 aiDisclosureIncluded: true', async () => {
    const harness = createWorkerHarness()
    const { tenant, ownerCtx, fqdn } = await setupTenantWithSite(harness, {
      userId: 'u-d5-chat',
      email: 'owner@d5-chat.test',
      tenantName: 'D5 Chat Co',
      tenantSlug: 'd5-chat',
      subdomainLabel: 'lumina-chat',
    })
    await confirmSampleProductFact(harness.runtime, tenant.id, ownerCtx.userId, harness.nowIso())

    const res = await harness.worker.fetch(
      new Request(`https://${fqdn}/_api/chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          sessionId: 'test-chat-sess-1',
          visitorMessage: 'What is the IP66 rating and 150W luminous output of your highbay?',
          publishedFactsSummary: ['IP66 waterproof rating, 150W, 21000 lm output'],
        }),
      }),
    )

    expect(res.status).toBe(200)
    expect(res.headers.get('set-cookie')).toBeNull()
    const reply = (await res.json()) as { mode: string; aiDisclosureIncluded: boolean; replyText: string }
    expect(reply.aiDisclosureIncluded).toBe(true)
    expect(reply.mode).toBe('AI_ANSWER')
    expect(reply.replyText.length).toBeGreaterThan(0)
  })

  it('[D5] POST /_api/chat 询问报价与 MOQ 时自动进入 LEAD_CAPTURE_PROMPT 留资引导模式', async () => {
    const harness = createWorkerHarness()
    const { fqdn } = await setupTenantWithSite(harness, {
      userId: 'u-d5-lead',
      email: 'owner@d5-lead.test',
      tenantName: 'D5 Lead Co',
      tenantSlug: 'd5-lead',
      subdomainLabel: 'lumina-lead',
    })

    const res = await harness.worker.fetch(
      new Request(`https://${fqdn}/_api/chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          sessionId: 'test-chat-sess-2',
          visitorMessage: 'What is your FOB unit price and MOQ for 1000 units?',
          publishedFactsSummary: ['IP66 waterproof rating, 150W, 21000 lm output'],
        }),
      }),
    )

    expect(res.status).toBe(200)
    const reply = (await res.json()) as { mode: string; aiDisclosureIncluded: boolean }
    expect(reply.aiDisclosureIncluded).toBe(true)
    expect(reply.mode).toBe('LEAD_CAPTURE_PROMPT')
  })

  it('[D5] POST /_api/chat 在 dailyChatBudgetExhausted: true 时优雅降级为留言模式而非返回 500', async () => {
    const harness = createWorkerHarness()
    const { fqdn } = await setupTenantWithSite(harness, {
      userId: 'u-d5-budget',
      email: 'owner@d5-budget.test',
      tenantName: 'D5 Budget Co',
      tenantSlug: 'd5-budget',
      subdomainLabel: 'lumina-budget',
    })

    const res = await harness.worker.fetch(
      new Request(`https://${fqdn}/_api/chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          sessionId: 'test-chat-sess-3',
          visitorMessage: 'Can you share mounting bracket dimensions?',
          publishedFactsSummary: ['IP66 waterproof rating, 150W, 21000 lm output'],
          dailyChatBudgetExhausted: true,
        }),
      }),
    )

    expect(res.status).toBe(200)
    const reply = (await res.json()) as { mode: string; aiDisclosureIncluded: boolean }
    expect(reply.aiDisclosureIncluded).toBe(true)
    expect(reply.mode).toBe('BUDGET_DEGRADED_LEAVE_MESSAGE')
  })

  it('[E1] 已批准发送报价单支持 GET /_api/quote/:buyerViewToken 只读查看，伪造 token 返回 404/403', async () => {
    const harness = createWorkerHarness()
    const { ownerCtx, fqdn } = await setupTenantWithSite(harness, {
      userId: 'u-e1-quote',
      email: 'owner@e1-quote.test',
      tenantName: 'E1 Quote Co',
      tenantSlug: 'e1-quote',
      subdomainLabel: 'lumina-quote',
      promoteToT2: true,
    })

    const payout = await harness.runtime.tradePayments.proposePayoutAccount(ownerCtx, {
      channel: 'AIRWALLEX_DIRECT',
      beneficiaryName: 'E1 Quote Co Sdn Bhd',
      maskedAccountDisplay: 'AWX ****4411',
      stepUpVerified: true,
      ownerConsented: true,
    })

    const draftQuote = await harness.runtime.tradePayments.createQuoteDraft(ownerCtx, {
      inquiryId: 'inq-e1-001',
      currency: 'USD',
      incoterm: 'FOB',
      lines: [
        {
          sku: 'LED-HB-150',
          description: 'Industrial Highbay 150W',
          quantity: 20,
          unitPriceMinor: 12_500,
        },
      ],
      payoutAccountId: payout.id,
      validUntilIso: new Date(harness.nowMs() + 7 * 24 * 60 * 60 * 1000).toISOString(),
    })
    const sentQuote = await harness.runtime.tradePayments.approveAndSendQuote(ownerCtx, draftQuote.id)

    const validRes = await harness.worker.fetch(new Request(`https://${fqdn}/_api/quote/${encodeURIComponent(sentQuote.buyerViewToken)}`, { method: 'GET' }))
    expect(validRes.status).toBe(200)
    expect(validRes.headers.get('set-cookie')).toBeNull()
    const quoteBody = (await validRes.json()) as { quoteNumber: string; totalAmountMinor: number; currency: string }
    expect(quoteBody.quoteNumber).toBe(sentQuote.quoteNumber)
    expect(quoteBody.totalAmountMinor).toBe(250_000)
    expect(quoteBody.currency).toBe('USD')

    const forgedRes = await harness.worker.fetch(new Request(`https://${fqdn}/_api/quote/test-forged-quote-token`, { method: 'GET' }))
    expect([403, 404]).toContain(forgedRes.status)
  })

  it('[E1] GET /_api/invoice-verify/:qrToken 验真形式发票并返回收款户名与单号，篡改令牌返回 valid: false', async () => {
    const harness = createWorkerHarness()
    const { ownerCtx, fqdn } = await setupTenantWithSite(harness, {
      userId: 'u-e1-verify',
      email: 'owner@e1-verify.test',
      tenantName: 'E1 Verify Co',
      tenantSlug: 'e1-verify',
      subdomainLabel: 'lumina-verify',
      promoteToT2: true,
    })

    const payout = await harness.runtime.tradePayments.proposePayoutAccount(ownerCtx, {
      channel: 'BANK_BENEFICIARY',
      beneficiaryName: 'E1 Verify Co Sdn Bhd',
      maskedAccountDisplay: 'HSBC-MY ****9090',
      stepUpVerified: true,
      ownerConsented: true,
    })

    const draftQuote = await harness.runtime.tradePayments.createQuoteDraft(ownerCtx, {
      inquiryId: 'inq-e1-002',
      currency: 'USD',
      incoterm: 'CIF',
      lines: [
        {
          sku: 'LED-FL-200',
          description: 'Floodlight 200W IP66',
          quantity: 10,
          unitPriceMinor: 18_000,
        },
      ],
      payoutAccountId: payout.id,
      validUntilIso: new Date(harness.nowMs() + 7 * 24 * 60 * 60 * 1000).toISOString(),
    })
    const sentQuote = await harness.runtime.tradePayments.approveAndSendQuote(ownerCtx, draftQuote.id)

    const okRes = await harness.worker.fetch(
      new Request(`https://${fqdn}/_api/invoice-verify/${encodeURIComponent(sentQuote.verificationQrToken)}`, { method: 'GET' }),
    )
    expect(okRes.status).toBe(200)
    expect(okRes.headers.get('set-cookie')).toBeNull()
    const okData = (await okRes.json()) as { valid: boolean; beneficiaryName?: string; quoteNumber?: string }
    expect(okData.valid).toBe(true)
    expect(okData.beneficiaryName).toBe('E1 Verify Co Sdn Bhd')
    expect(okData.quoteNumber).toBe(sentQuote.quoteNumber)

    const tamperedRes = await harness.worker.fetch(
      new Request(`https://${fqdn}/_api/invoice-verify/${encodeURIComponent(`${sentQuote.verificationQrToken}x`)}`, {
        method: 'GET',
      }),
    )
    expect([200, 400, 422]).toContain(tamperedRes.status)
    const tamperedData = (await tamperedRes.json()) as { valid: boolean }
    expect(tamperedData.valid).toBe(false)
  })

  it('[E3] 支付 Webhook 伪造签名返回 401/403，且在非 webhookApiDomain（商户站点域名）被拒绝', async () => {
    const harness = createWorkerHarness()
    const { fqdn } = await setupTenantWithSite(harness, {
      userId: 'u-e3-sig',
      email: 'owner@e3-sig.test',
      tenantName: 'E3 Sig Co',
      tenantSlug: 'e3-sig',
      subdomainLabel: 'lumina-e3-sig',
      promoteToT2: true,
    })

    const rawBody = JSON.stringify({
      eventId: 'evt-forged-001',
      tenantId: 'tenant-missing',
      requestId: 'req-missing',
      paymentRequestId: 'req-missing',
      status: 'SUCCEEDED',
      reportedStatus: 'SUCCEEDED',
    })

    const forgedRes = await harness.worker.fetch(
      new Request(`https://${WEBHOOK_API_DOMAIN}/webhooks/payment`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-webhook-signature': 'test-forged-signature-000000',
        },
        body: rawBody,
      }),
    )
    expect([401, 403]).toContain(forgedRes.status)

    const validSig = harness.runtime.adapters.payment.signWebhookPayload(rawBody)
    const wrongDomainRes = await harness.worker.fetch(
      new Request(`https://${fqdn}/webhooks/payment`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-webhook-signature': validSig,
        },
        body: rawBody,
      }),
    )
    expect([403, 404]).toContain(wrongDomainRes.status)
  })

  it('[E3] 支付 Webhook 载荷夹带疑似 16 位银行卡号（PAN）时返回 HTTP 422 validation_failed', async () => {
    const harness = createWorkerHarness()
    const { tenant } = await setupTenantWithSite(harness, {
      userId: 'u-e3-pan',
      email: 'owner@e3-pan.test',
      tenantName: 'E3 PAN Co',
      tenantSlug: 'e3-pan',
      subdomainLabel: 'lumina-e3-pan',
      promoteToT2: true,
    })

    const suspectedPan = ['4111', '1111', '1111', '1111'].join('')
    const rawBody = JSON.stringify({
      eventId: 'evt-pan-001',
      tenantId: tenant.id,
      requestId: 'req-pan-001',
      paymentRequestId: 'req-pan-001',
      status: 'SUCCEEDED',
      reportedStatus: 'SUCCEEDED',
      rawNote: `payer card ${suspectedPan}`,
    })
    const sig = harness.runtime.adapters.payment.signWebhookPayload(rawBody)

    const res = await harness.worker.fetch(
      new Request(`https://${WEBHOOK_API_DOMAIN}/webhooks/payment`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-webhook-signature': sig,
        },
        body: rawBody,
      }),
    )

    expect(res.status).toBe(422)
    const errBody = (await res.json()) as { code?: string; error?: string }
    expect(errBody.code ?? errBody.error).toBe('validation_failed')
  })

  it('[E3] 合法 HMAC 签名的 SUCCEEDED 回调重放 10 次全部返回 HTTP 200，且严格只生成 1 条零抽佣结算记录', async () => {
    const harness = createWorkerHarness()
    const { tenant, ownerCtx } = await setupTenantWithSite(harness, {
      userId: 'u-e3-idem',
      email: 'owner@e3-idem.test',
      tenantName: 'E3 Idem Co',
      tenantSlug: 'e3-idem',
      subdomainLabel: 'lumina-e3-idem',
      promoteToT2: true,
    })

    const payout = await harness.runtime.tradePayments.proposePayoutAccount(ownerCtx, {
      channel: 'AIRWALLEX_DIRECT',
      beneficiaryName: 'E3 Idem Co Sdn Bhd',
      maskedAccountDisplay: 'AWX ****7788',
      stepUpVerified: true,
      ownerConsented: true,
    })
    const draftQuote = await harness.runtime.tradePayments.createQuoteDraft(ownerCtx, {
      inquiryId: 'inq-e3-001',
      currency: 'USD',
      incoterm: 'FOB',
      lines: [
        {
          sku: 'LED-HB-150',
          description: 'Industrial Highbay 150W',
          quantity: 10,
          unitPriceMinor: 10_000,
        },
      ],
      payoutAccountId: payout.id,
      validUntilIso: new Date(harness.nowMs() + 7 * 24 * 60 * 60 * 1000).toISOString(),
    })
    const sentQuote = await harness.runtime.tradePayments.approveAndSendQuote(ownerCtx, draftQuote.id)

    const paymentReq = await harness.runtime.tradePayments.createMilestonePaymentLink(ownerCtx, {
      quoteId: sentQuote.id,
      milestoneKind: 'DEPOSIT',
      amountMinor: 30_000,
      channel: 'AIRWALLEX_DIRECT',
      expiresAtIso: new Date(harness.nowMs() + 3 * 24 * 60 * 60 * 1000).toISOString(),
      idempotencyKey: 'test-pay-link-e3-001',
    })

    const rawBody = JSON.stringify({
      eventId: 'evt-e3-success-001',
      tenantId: tenant.id,
      paymentRequestId: paymentReq.id,
      requestId: paymentReq.id,
      status: 'SUCCEEDED',
      reportedStatus: 'SUCCEEDED',
      // FIX-FRZ-06-AMT（所有者 2026-12-03 裁定）：SUCCEEDED 回调必须带与收款单一致的金额与币种
      amountMinor: 30_000,
      currency: 'USD',
      pspFeeMinor: 600,
    })
    const sig = harness.runtime.adapters.payment.signWebhookPayload(rawBody)

    for (let i = 0; i < 10; i += 1) {
      const res = await harness.worker.fetch(
        new Request(`https://${WEBHOOK_API_DOMAIN}/webhooks/payment`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-webhook-signature': sig,
          },
          body: rawBody,
        }),
      )
      expect(res.status).toBe(200)
      const body = (await res.json()) as { deduplicated: boolean; currentStatus?: string }
      if (i > 0) {
        expect(body.deduplicated).toBe(true)
      }
    }

    const settlements = harness.runtime.tradePayments.listSettlementRows(tenant.id)
    expect(settlements).toHaveLength(1)
    expect(settlements[0]?.grossMinor).toBe(30_000)
    expect(settlements[0]?.pspFeeMinor).toBe(600)
    expect(settlements[0]?.netMinor).toBe(29_400)
    expect('platformCommission' in (settlements[0] as unknown as Record<string, unknown>)).toBe(false)
  })

  it('[Health] GET /_api/health 返回 HTTP 200 { ok: true } 且不下发 Set-Cookie', async () => {
    const harness = createWorkerHarness()
    const { fqdn } = await setupTenantWithSite(harness, {
      userId: 'u-health',
      email: 'owner@health.test',
      tenantName: 'Health Probe Co',
      tenantSlug: 'health-probe',
      subdomainLabel: 'lumina-health',
    })

    const res = await harness.worker.fetch(new Request(`https://${fqdn}/_api/health`, { method: 'GET' }))
    expect(res.status).toBe(200)
    expect(res.headers.get('set-cookie')).toBeNull()
    const body = (await res.json()) as { ok: boolean }
    expect(body.ok).toBe(true)
  })
})
