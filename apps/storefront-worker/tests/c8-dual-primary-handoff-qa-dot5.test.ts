// C8-04/07 and C7-03: a preferred-host change should not require a new release.
// All hosts are fixtures. TXT values come from the in-memory sandbox, not DNS.
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { createStaticSiteRenderer } from '@platform/renderer'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import type { BoundDomainRecord } from '@platform/site-engine'
import { afterEach, expect, it, vi } from 'vitest'
import { createStorefrontWorker } from '../src/index.ts'

const bookmark = '/zh-CN/contact?utm_source=showroom&model=Lamp+Kit'
const url = (hostname: string) => 'https://' + hostname + bookmark

function contact(title: string, chinese: boolean) {
  return {
    root: { props: { title } },
    content: [
      {
        type: 'InquiryForm',
        props: {
          id: 'catalogue-contact',
          title,
          extraFields: [],
          submitLabel: chinese ? '发询盘' : 'Inquire',
          successMessage: chinese ? '谢谢' : 'Thank you',
          consentText: chinese ? '同意使用我的资料回复询盘。' : 'Use my details to respond to this inquiry.',
        },
      },
    ],
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('switches two verified hosts in both directions without a release and serves the next edition on every bookmark', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const external = vi.fn(() => {
    throw new Error('Unexpected external request')
  })
  vi.stubGlobal('fetch', external)
  const runtime = createPlatformBackendRuntime()
  const { siteEngine, adapters, tenancy } = runtime
  expect(adapters.customDomain.sandbox).toBe(true)
  expect(adapters.mail.sandbox).toBe(true)
  expect([adapters.edgeKv.impl, adapters.storage.impl]).toEqual(['builtin', 'builtin'])
  const worker = createStorefrontWorker({ runtime })
  const renderer = createStaticSiteRenderer()

  async function activate(record: BoundDomainRecord, makePrimary: boolean) {
    const { tenantId, hostname, txtRecordValue } = record
    const verified = await siteEngine.verifyDomainTxtAndActivate({ tenantId, hostname, observedTxtValues: [txtRecordValue], makePrimary })
    expect(verified).toMatchObject({ tenantId, hostname, txtVerified: true, isPrimary: makePrimary })
  }

  async function merchant(label: string) {
    const ip = '192.0.2.31'
    const otp = await tenancy.requestLoginOtp({ email: label + '@example.test', ip })
    const { tenant } = await tenancy.registerWithOtp({
      challengeId: otp.challengeId,
      code: otp.codeForLocalDevOnly ?? '',
      ip,
      userId: 'owner-' + label,
      tenantName: 'Fixture ' + label,
      tenantSlug: 'lighting-' + label,
      idempotencyKey: 'register-' + label,
    })
    const tenantId = tenant.id
    const platform = siteEngine.allocatePlatformSubdomain(tenantId, 'lighting-' + label)
    const request = (prefix: string) => siteEngine.requestCustomDomain({ tenantId, hostname: prefix + '.' + label + '.example.test', trustLevel: 'T1' })
    const www = await request('www')
    await activate(www, true)

    // Use an explicit compile base; host promotion itself is not an SEO rewrite.
    async function publish(releaseId: string, heading: string) {
      const demo = buildDemoCompileInput()
      const locales = { en: contact('Lighting enquiry', false), 'zh-CN': contact(heading, true) }
      const pages = demo.site.pages.map((page) => (page.type === 'CONTACT' ? { ...page, document: { schemaVersion: 1, locales } } : page))
      const { files } = renderer.compileStaticSiteRelease({
        ...demo,
        tenantId,
        releaseId,
        baseUrl: 'https://' + www.hostname,
        trustLevel: 'T1',
        site: { ...demo.site, pages },
      })
      const { storagePrefix } = await siteEngine.publishStaticRelease({ tenantId, releaseId, trustLevel: 'T1', servingState: 'NORMAL', files })
      return { tenantId, releaseId, storagePrefix, heading }
    }
    return { request, platform, www, publish }
  }

  interface Edition {
    tenantId: string
    releaseId: string
    storagePrefix: string
    heading: string
  }
  const get = (address: string) => worker.fetch(new Request(address))
  async function read(address: string, heading: string) {
    const response = await get(address)
    expect(response.status, address).toBe(200)
    expect(response.headers.get('location')).toBeNull()
    expect(response.headers.get('content-type')).toContain('text/html')
    const html = await response.text()
    expect(html).toContain('<html lang="zh-CN"')
    const main = html.match(/<main\b[^>]*>([\s\S]*?)<\/main>/)?.[1] ?? ''
    expect(main.match(/<h2>[^<]*<\/h2>/g)).toEqual(['<h2>' + heading + '</h2>'])
    expect(main.match(/<form\b[^>]*action="\/_api\/inquiry"/g)).toHaveLength(1)
    return html
  }

  async function check(edition: Edition, primary: string, aliases: string[]) {
    const { heading, ...release } = edition
    const pointers = []
    for (const hostname of [primary, ...aliases]) {
      const pointer = await adapters.edgeKv.resolveHost(hostname)
      expect(pointer).toMatchObject({ hostname, ...release })
      pointers.push(pointer)
    }
    const html = await read(url(primary), heading)
    for (const alias of aliases) {
      const response = await get(url(alias))
      expect(response.status, alias).toBe(301)
      const location = response.headers.get('location')
      expect(location, alias).toBe(url(primary))
      if (!location) throw new Error('Missing redirect destination')
      expect(await read(location, heading)).toBe(html)
    }
    return { html, pointers }
  }

  const a = await merchant('birch')
  const b = await merchant('cedar')
  const first = await a.publish('birch-v1', '白桦台灯询价')
  const peer = await b.publish('cedar-v1', '雪松吊灯询价')
  expect(first.tenantId).not.toBe(peer.tenantId)
  const checkPeer = () => check(peer, b.www.hostname, [b.platform])
  const baseline = await checkPeer()
  const original = await check(first, a.www.hostname, [a.platform])

  const shop = await a.request('shop')
  expect(shop).toMatchObject({ txtVerified: false, isPrimary: false })
  expect(await adapters.edgeKv.resolveHost(shop.hostname)).toBeNull()
  const pending = await get(url(shop.hostname))
  expect(pending.status).toBe(404)
  expect(pending.headers.get('location')).toBeNull()
  expect(await check(first, a.www.hostname, [a.platform])).toEqual(original)
  expect(await checkPeer()).toEqual(baseline)

  const aliases = [a.platform, shop.hostname]
  await activate(shop, false)
  const before = await check(first, a.www.hostname, aliases)
  expect(before.html).toBe(original.html)
  expect(await checkPeer()).toEqual(baseline)

  await activate(shop, true)
  const switched = await check(first, shop.hostname, [a.platform, a.www.hostname])
  expect(switched.html).toBe(original.html)
  expect(await checkPeer()).toEqual(baseline)

  await activate(a.www, true)
  expect(await check(first, a.www.hostname, aliases)).toEqual(before)
  expect(await checkPeer()).toEqual(baseline)

  const second = await a.publish('birch-v2', '白桦落地灯询价')
  const updated = await check(second, a.www.hostname, aliases)
  expect(updated.html).not.toContain(first.heading)
  expect(await checkPeer()).toEqual(baseline)
  expect(external).not.toHaveBeenCalled()
})
