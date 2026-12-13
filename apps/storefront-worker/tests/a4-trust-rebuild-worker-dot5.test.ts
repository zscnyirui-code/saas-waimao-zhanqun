// A4-01/02/03 + C6-12: the test explicitly hands the refreshed merchant tier to the
// renderer and publisher. Approval is not a deployment, and no crawler is contacted.
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { type CompiledReleaseArtifact, type CompileInput, compileIncrementalSiteRelease, createStaticSiteRenderer } from '@platform/renderer'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { afterEach, expect, it, vi } from 'vitest'
import { createStorefrontWorker } from '../src/index.ts'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

function unlisted(title: string) {
  return {
    root: { props: { title, noindex: true } },
    content: [{ type: 'RichText', props: { id: 'catalogue-note', _v: 1, width: 'normal', content: { blocks: [{ type: 'p', children: [{ text: title }] }] } } }],
  }
}

function catalogue() {
  const demo = buildDemoCompileInput()
  const pages = [...demo.site.pages]
  pages.push({
    id: 'a4000000-0000-4000-8000-000000000003',
    type: 'CUSTOM',
    route: '/note',
    document: { schemaVersion: 1, locales: { en: unlisted('Catalogue note'), 'zh-CN': unlisted('目录说明') } },
  })
  return { ...demo, site: { ...demo.site, pages } }
}

it('keeps the original noindex release live until the verified merchant republishes, without lifting page exclusions', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const outbound = vi.fn(() => {
    throw new Error('Unexpected external fetch')
  })
  vi.stubGlobal('fetch', outbound)
  const runtime = createPlatformBackendRuntime({ now: () => new Date('2026-12-13T09:00:00Z') })
  const { tenancy, siteEngine, adapters, wallet } = runtime
  expect(adapters.profile).toBe('local')
  expect(adapters.kyb.sandbox).toBe(true)
  expect(adapters.mail.sandbox).toBe(true)
  const ip = '192.0.2.15'
  const otp = await tenancy.requestLoginOtp({ email: 'owner@example.test', ip })
  const { tenant, owner } = await tenancy.registerWithOtp({
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly ?? '',
    ip,
    userId: 'catalogue-owner',
    tenantName: 'Sample Lighting',
    tenantSlug: 'sample-lighting',
    idempotencyKey: 'register-sample-lighting',
  })
  const tenantId = tenant.id
  const context = (requestId: string) => tenancy.switchTenantContext({ userId: owner.userId, targetTenantId: tenantId, requestId })
  const initial = context('before-review')
  expect(initial.trustLevel).toBe('T0')
  const host = siteEngine.allocatePlatformSubdomain(tenantId, 'sample-lighting')
  expect(host).toMatch(/\.test$/)
  const baseUrl = 'https://' + host
  const renderer = createStaticSiteRenderer()
  const worker = createStorefrontWorker({ runtime })
  const pointer = () => adapters.edgeKv.resolveHost(host)

  async function publish(version: CompileInput, artifact: CompiledReleaseArtifact) {
    const { releaseId, trustLevel, servingState } = version
    await siteEngine.publishStaticRelease({ tenantId, releaseId, trustLevel, servingState, files: artifact.files })
    expect(await pointer()).toMatchObject({ tenantId, releaseId })
  }

  async function read(path: string) {
    const response = await worker.fetch(new Request(baseUrl + path))
    expect(response.status, path).toBe(200)
    return { body: await response.text(), robots: response.headers.get('x-robots-tag') ?? '' }
  }

  async function snapshot(allow: boolean) {
    const { body: robots } = await read('/robots.txt')
    const lines = robots.split(/\r?\n/)
    expect(lines).toContain(allow ? 'Allow: /' : 'Disallow: /')
    expect(lines).not.toContain(allow ? 'Disallow: /' : 'Allow: /')
    expect(lines.filter((line) => line.startsWith('Sitemap:'))).toEqual(allow ? ['Sitemap: ' + baseUrl + '/sitemap.xml'] : [])
    const pages = []
    for (const path of ['/contact', '/zh-CN/contact', '/note', '/zh-CN/note']) {
      const page = await read(path)
      const noindex = !allow || path.endsWith('/note')
      const tags = (page.body.match(/<meta\b[^>]*>/gi) ?? []).filter((tag) => /\bname=["']robots["']/i.test(tag))
      expect(tags, path).toHaveLength(1)
      const directives = /\bcontent=["']([^"']+)["']/i
        .exec(tags[0] ?? '')?.[1]
        ?.toLowerCase()
        .split(/[,\s]+/)
      expect(directives, path).toContain(noindex ? 'noindex' : 'index')
      expect(directives, path).not.toContain(noindex ? 'index' : 'noindex')
      if (!allow) expect(page.robots, path).toMatch(/\bnoindex\b/i)
      else if (!noindex) expect(page.robots, path).not.toMatch(/\bnoindex\b/i)
      expect(page.body, path).toContain('href="' + baseUrl + path + '"')
      pages.push(page)
    }
    return { robots, pages }
  }

  const v1: CompileInput = { ...catalogue(), tenantId, baseUrl, releaseId: 'catalogue-first', trustLevel: initial.trustLevel }
  const first = renderer.compileStaticSiteRelease(v1)
  await publish(v1, first)
  const original = await pointer()
  const before = await snapshot(false)
  const copy = { ...v1, releaseId: 'catalogue-next' }
  // Changing just the release ID must not be the reason this test sees a full rebuild.
  const control = compileIncrementalSiteRelease(first, v1, copy, renderer.fullBlockRegistry)
  expect(control.mode).toBe('INCREMENTAL')
  expect(control.recompiledPageIds).toEqual([])

  // The first-topup flag, screening result, fee and non-resolvable document reference are synthetic.
  const charge = vi.spyOn(wallet.gateForTenant(tenantId), 'charge').mockResolvedValue(undefined)
  const screen = vi.spyOn(adapters.kyb, 'screenEntity').mockResolvedValue({
    sandbox: true,
    sanctionHit: false,
    requiresManualReview: false,
    screeningRef: 'fixture-review',
  })
  tenancy.markFirstTopupCompleted(tenantId)
  const result = await tenancy.submitKybCase(initial, {
    idempotencyKey: 'review-fixture',
    registrationCountry: 'SG',
    registrationNumber: 'fixture-registration',
    legalName: 'Sample Lighting',
    legalRepresentative: 'Fixture Owner',
    registeredAddress: 'Fixture Site',
    operatingAddress: 'Fixture Site',
    beneficialOwners: [{ name: 'Fixture Owner', nationality: 'SG', residencyCountry: 'SG', ownershipPercent: 100 }],
    documents: [{ docKind: 'BUSINESS_REGISTRATION', encryptedStorageKey: 'fixture/placeholder', retainUntilIso: '2031-12-13T00:00:00Z' }],
    domainOrCorporateEmailVerified: true,
  })
  expect(result).toMatchObject({ tenantId, status: 'APPROVED' })
  expect(charge).toHaveBeenCalledTimes(1)
  expect(screen).toHaveBeenCalledTimes(1)
  const refreshed = context('after-review')
  expect(refreshed.trustLevel).toBe('T1')
  const v2 = { ...copy, trustLevel: refreshed.trustLevel }
  const next = compileIncrementalSiteRelease(first, v1, v2, renderer.fullBlockRegistry)
  expect(next.mode).toBe('FULL_REBUILD')
  expect(next.reusedPageIds).toEqual([])
  expect([...next.recompiledPageIds].sort()).toEqual(v1.site.pages.map((page) => page.id).sort())
  expect(next.artifact).toEqual(renderer.compileStaticSiteRelease(v2))
  expect(await pointer()).toEqual(original)
  expect(await snapshot(false)).toEqual(before)

  await publish(v2, next.artifact)
  await snapshot(true)
  const { body: xml } = await read('/sitemap.xml')
  const urls = Array.from(xml.matchAll(/<loc>\s*([^<]+?)\s*<\/loc>/g), (m) => m[1])
  for (const prefix of ['', '/zh-CN']) {
    expect(urls).toContain(baseUrl + prefix + '/contact')
    expect(urls).not.toContain(baseUrl + prefix + '/note')
  }
  expect(outbound).not.toHaveBeenCalled()
})
