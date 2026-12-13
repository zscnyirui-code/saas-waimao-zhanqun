// D1-02/06, D2-02. Resolve product IDs from the actual localized HTML. Selection is
// explicit here: no browser cart, quantity mapping, customer mail or real deployment.
import { createNotificationsAndCrmProHub } from '@platform/crm-inquiries'
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { type CompileInput, createStaticSiteRenderer } from '@platform/renderer'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { afterEach, expect, it, vi } from 'vitest'
import { createStorefrontWorker } from '../src/index.ts'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

it('双语站点的同款链接进询盘车，商户收件与需求摘要只按首次选择顺序列出两种型号', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const offline = vi.fn((): never => {
    throw new Error('Unexpected external request or provider')
  })
  vi.stubGlobal('fetch', offline)
  const now = () => new Date('2026-12-13T12:00:00.000Z')
  const runtime = createPlatformBackendRuntime({ now })
  const { tenancy, catalogFacts, siteEngine, crmInquiries: crm, adapters, growthOps, wallet } = runtime
  vi.spyOn(runtime.modelGateway, 'invoke').mockImplementation(offline)
  expect([adapters.storage.impl, adapters.edgeKv.impl]).toStrictEqual(['builtin', 'builtin'])
  expect(adapters.mail.sandbox).toBe(true)
  const ip = '192.0.2.76'
  const otp = await tenancy.requestLoginOtp({ ip, email: 'owner@cart-fixture.example' })
  const { owner, tenant } = await tenancy.registerWithOtp({
    ip,
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly ?? '',
    userId: 'fixture-cart-owner',
    tenantSlug: 'dual-lamps',
    tenantName: 'Fixture lamps',
    idempotencyKey: 'fixture-cart-register',
  })
  const tenantId = tenant.id
  const merchant = tenancy.switchTenantContext({ targetTenantId: tenantId, userId: owner.userId, requestId: 'fixture-review' })
  const hub = createNotificationsAndCrmProHub({
    now,
    crm,
    mail: adapters.mail,
    audit: growthOps.auditLedger,
    factsForTenant: (id) => catalogFacts.readerForTenant(id),
    walletForTenant: (id) => wallet.gateForTenant(id),
    channelSender: offline,
    outboundWebhookSender: offline,
    resolveWebhookHostIps: offline,
  })
  const buyerEmail = 'buyer@cart-fixture.example'
  await adapters.mail.addSuppression(tenantId, buyerEmail)
  const gate = wallet.gateForTenant(tenantId)
  expect((await gate.available())?.availableMicros ?? 0).toBe(0)
  const charge = vi.spyOn(gate, 'charge')
  const host = siteEngine.allocatePlatformSubdomain(tenantId, 'dual-lamps')
  const baseUrl = 'https://' + host
  const worker = createStorefrontWorker({ runtime, nowMs: () => now().getTime() })
  const product = (modelCode: string) => catalogFacts.upsertProduct({ tenantId, modelCode, categoryCode: 'lighting', variants: [] })
  const a = product('PANEL-A')
  const b = product('DESK-B')
  expect(a.id).not.toBe(b.id)
  const locales = ['en', 'zh-CN'] as const
  type Locale = (typeof locales)[number]
  const prefix = { en: '', 'zh-CN': '/zh-CN' }
  const label = (item: typeof a, locale: Locale) => (locale === 'en' ? 'Lamp ' : '灯具 ') + item.modelCode
  const documentFor = (detail?: typeof a) => {
    function page(locale: Locale) {
      const title = detail ? label(detail, locale) : locale === 'en' ? 'Choose lighting' : '选择灯具'
      const button = (item: typeof a) => ({ label: label(item, locale), link: { kind: 'product', productId: item.id } })
      const actions = detail ? {} : { primaryAction: button(a), secondaryAction: button(b) }
      const props = { id: 'lamps', _v: 1, headline: title, media: { kind: 'none' }, align: 'start', ...actions }
      return { root: { props: { title } }, content: [{ type: 'Hero', props }] }
    }
    return { schemaVersion: 1, locales: { en: page('en'), 'zh-CN': page('zh-CN') } }
  }
  const demo = buildDemoCompileInput()
  const pages: CompileInput['site']['pages'][number][] = demo.site.pages.map((p) => (p.type === 'HOME' ? { ...p, document: documentFor() } : p))
  // Explicit detail pages at the renderer's product routes, not automatic PIM page creation.
  pages.push(
    { id: 'd1020000-0000-4000-8000-000000000001', type: 'CUSTOM', route: '/products/' + a.id, document: documentFor(a) },
    { id: 'd1020000-0000-4000-8000-000000000002', type: 'CUSTOM', route: '/products/' + b.id, document: documentFor(b) },
  )
  const releaseId = 'fixture-cart-bilingual'
  const { files } = createStaticSiteRenderer().compileStaticSiteRelease({
    ...demo,
    tenantId,
    releaseId,
    baseUrl,
    trustLevel: 'T1',
    today: now().toISOString().slice(0, 10),
    site: { ...demo.site, pages },
  })
  await siteEngine.publishStaticRelease({ tenantId, releaseId, trustLevel: 'T1', servingState: 'NORMAL', files })
  const live = await adapters.edgeKv.resolveHost(host)
  expect(live).toMatchObject({ tenantId, releaseId })

  async function main(url: URL, locale: Locale) {
    expect(url.origin).toBe(baseUrl)
    const response = await worker.fetch(new Request(url))
    expect(response.status).toBe(200)
    const html = await response.text()
    expect(html).toContain('<html lang="' + locale + '"')
    return html.match(/<main\b[^>]*>([\s\S]*?)<\/main>/)?.[1] ?? ''
  }
  async function products(locale: Locale) {
    const home = new URL(prefix[locale] || '/', baseUrl)
    const actions = (await main(home, locale)).match(/<div class="hero-actions">([\s\S]*?)<\/div>/)?.[1] ?? ''
    const links = [...actions.matchAll(/<a\b[^>]*href="([^"]+)"[^>]*>([^<]+)<\/a>/g)]
    expect(links.map((m) => m[2])).toStrictEqual([label(a, locale), label(b, locale)])
    async function resolve(index: number, item: typeof a) {
      const href = links[index]?.[1]
      if (!href) throw new Error('Missing product link')
      const target = new URL(href, home)
      expect(target.pathname).toBe(prefix[locale] + '/products/' + item.id)
      expect(await main(target, locale)).toContain('<h1>' + label(item, locale) + '</h1>')
      return target.pathname.split('/').at(-1)
    }
    return { a: await resolve(0, a), b: await resolve(1, b) }
  }
  const en = await products(locales[0])
  const zh = await products(locales[1])
  const productIds = [en.b, en.a, zh.b]
  expect(productIds).toStrictEqual([b.id, a.id, b.id])
  const message = 'Could you compare these two lamps?'
  const payload = JSON.stringify({
    entryKind: 'INQUIRY_CART',
    buyerName: 'Fixture Buyer',
    buyerEmail,
    productIds,
    message,
    idempotencyKey: 'selected-lamp-cart',
    turnstileVerified: true,
    hasValidMxRecord: true,
  })
  async function submit(replay: boolean) {
    const response = await worker.fetch(
      new Request(baseUrl + '/_api/inquiry', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'cf-connecting-ip': '198.51.100.96', 'cf-ipcountry': 'SE' },
        body: payload,
      }),
    )
    expect(response.status).toBe(replay ? 200 : 201)
    const result = (await response.json()) as { inquiryId: string }
    expect(result).toMatchObject({ inquiryId: expect.any(String), status: 'NEW', deduplicated: replay })
    return result.inquiryId
  }
  const inbox = () => crm.listMerchantInquiries(merchant)
  expect(inbox()).toHaveLength(0)
  const id = await submit(false)
  const snapshot = () => {
    const rows = inbox()
    expect(rows).toMatchObject([
      {
        id,
        productIds: [b.id, a.id],
        message,
        mergedSubmissionCount: 1,
        status: 'NEW',
        firstRespondedAtIso: null,
        intentReasons: expect.arrayContaining(['specific_product_interest', 'quote_or_cart_entry']),
      },
    ])
    const summary = hub.summarizeAndDetectInquiryLanguage(merchant, id)
    expect(summary.coreRequirements).toStrictEqual(['Products requested: ' + b.id + ', ' + a.id])
    const events = growthOps.auditLedger.queryForTenant(tenantId).filter((event) => event.targetType === 'inquiry')
    expect(events).toMatchObject([{ actorKind: 'BUYER', action: 'inquiry.submitted', targetId: id, safeMetadata: { entryKind: 'INQUIRY_CART' } }])
    const contacts = crm.listContacts(tenantId)
    expect(contacts).toMatchObject([{ id: rows[0]?.contactId, inquiryCount: 1 }])
    return { rows, summary, events, contacts }
  }
  const original = snapshot()
  expect(await submit(true)).toBe(id)
  expect(snapshot()).toStrictEqual(original)
  expect(await adapters.edgeKv.resolveHost(host)).toStrictEqual(live)
  expect(adapters.mail.listInboxForTenant(tenantId)).toHaveLength(0)
  expect(charge).not.toHaveBeenCalled()
  expect(offline).not.toHaveBeenCalled()
})
