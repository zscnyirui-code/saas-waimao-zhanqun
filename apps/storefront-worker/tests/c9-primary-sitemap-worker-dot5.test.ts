// C8-07/C7-03/C9-01. T1 and the primary base URL are inputs. All requests stay inside the local Worker.
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { createStaticSiteRenderer } from '@platform/renderer'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { afterEach, expect, it, vi } from 'vitest'
import { createStorefrontWorker } from '../src/index.ts'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('converges a platform bookmark and the advertised sitemap on self-canonical pages of the primary domain', async () => {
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
  const ip = '203.0.113.17'
  const otp = await tenancy.requestLoginOtp({ email: 'catalogue@example.test', ip })
  const { tenant } = await tenancy.registerWithOtp({
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly ?? '',
    ip,
    userId: 'owner-catalogue',
    tenantName: 'Catalogue lights',
    tenantSlug: 'catalogue-lights',
    idempotencyKey: 'register-catalogue',
  })
  const tenantId = tenant.id
  const platform = siteEngine.allocatePlatformSubdomain(tenantId, 'catalogue-lights')
  const hostname = 'www.catalogue.example.test'
  const pending = await siteEngine.requestCustomDomain({ tenantId, hostname, trustLevel: 'T1' })
  const primary = await siteEngine.verifyDomainTxtAndActivate({ tenantId, hostname, observedTxtValues: [pending.txtRecordValue], makePrimary: true })
  expect(primary).toMatchObject({ hostname, isPrimary: true, txtVerified: true, sslStatus: 'ACTIVE' })

  const baseUrl = 'https://' + primary.hostname
  const releaseId = 'catalogue-primary'
  const legacy = '/zh-CN/contact-us'
  const target = '/zh-CN/contact'
  const renderer = createStaticSiteRenderer()
  const { files } = renderer.compileStaticSiteRelease({ ...buildDemoCompileInput(), tenantId, releaseId, baseUrl, trustLevel: 'T1' })
  await siteEngine.publishStaticRelease({ tenantId, releaseId, trustLevel: 'T1', servingState: 'NORMAL', files, redirectMap: { [legacy]: target } })
  for (const host of [platform, hostname]) expect(await adapters.edgeKv.resolveHost(host)).toMatchObject({ tenantId, releaseId })

  const worker = createStorefrontWorker({ runtime })
  async function redirect(url: string) {
    const response = await worker.fetch(new Request(url))
    expect(response.status, url).toBe(301)
    const location = response.headers.get('location')
    if (!location) throw new Error('Missing Location for ' + url)
    return location
  }
  async function get(url: string, contentType: string) {
    const response = await worker.fetch(new Request(url))
    expect(response.status, url).toBe(200)
    expect(response.headers.get('content-type')).toContain(contentType)
    return response.text()
  }

  // A combined 301 is also valid; the old path must still resolve on the primary domain itself.
  const alias = 'https://' + platform
  const first = await redirect(alias + legacy)
  const destination = first === baseUrl + legacy ? await redirect(first) : first
  expect(destination).toBe(baseUrl + target)
  if (first === destination) expect(await redirect(baseUrl + legacy)).toBe(destination)
  const contact = await get(destination, 'text/html')
  expect(contact.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i)?.[1]).toContain('提交询盘')

  const robotsUrl = await redirect(alias + '/robots.txt')
  expect(robotsUrl).toBe(baseUrl + '/robots.txt')
  const robots = await get(robotsUrl, 'text/plain')
  expect(robots).toMatch(/^User-agent:\s*\*\s*$/im)
  expect(robots).toMatch(/^Allow:\s*\/\s*$/im)
  expect(robots).not.toMatch(/^Disallow:\s*\/\s*$/im)
  const maps = Array.from(robots.matchAll(/^Sitemap:\s*(\S+)/gim), (match) => match[1])
  expect(maps).toEqual([baseUrl + '/sitemap.xml'])
  const xml = await get(maps[0] ?? '', 'application/xml')
  expect(xml).toMatch(/<urlset\b[^>]*>[\s\S]*<\/urlset>/)
  const locations = Array.from(xml.matchAll(/<loc>\s*([^<]+?)\s*<\/loc>/g), (match) => match[1] ?? '')
  const expected = ['/', '/contact', '/privacy', '/terms', '/zh-CN', '/zh-CN/contact', '/zh-CN/privacy', '/zh-CN/terms']
  expect([...locations].sort()).toEqual(expected.map((path) => baseUrl + path).sort())

  // Follow every advertised URL rather than comparing the renderer's own metadata with itself.
  for (const url of locations) {
    const html = url === destination ? contact : await get(url, 'text/html')
    const head = html.match(/<head\b[^>]*>([\s\S]*?)<\/head>/i)?.[1] ?? ''
    const links = (head.match(/<link\b[^>]*>/gi) ?? []).filter((tag) => /\srel=["']canonical["']/i.test(tag))
    expect(
      links.map((tag) => /\shref=["']([^"']+)["']/i.exec(tag)?.[1]),
      url,
    ).toEqual([url])
  }
  expect(external).not.toHaveBeenCalled()
})
