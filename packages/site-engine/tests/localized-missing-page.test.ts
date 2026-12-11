import { createAdapterSuite } from '@platform/adapters'
import { CORE_BLOCKS, createRegistry } from '@platform/sitespec'
import { describe, expect, it } from 'vitest'
import { createSiteEngine } from '../src/index.ts'

const signingSecret = 'synthetic-localized-404-test-only'
const html = (marker: string) => ({
  content: `<!doctype html><html><body><h1>${marker}</h1></body></html>`,
  contentType: 'text/html; charset=utf-8',
})
const root404 = 'ROOT_MISSING_PAGE'
const simplified404 = '简体缺页'
const traditional404 = '繁體缺頁'
const availablePage = '已发布页面'

async function publish(files: Record<string, ReturnType<typeof html>>) {
  const suite = createAdapterSuite({ profile: 'local', signingSecret })
  const engine = createSiteEngine({
    edgeKv: suite.edgeKv,
    storage: suite.storage,
    customDomain: suite.customDomain,
    blockRegistry: createRegistry(CORE_BLOCKS),
    platformSiteRootDomain: 'sites.neutral-host.test',
    adminControlPlaneDomain: 'admin.control-plane.test',
    signingSecret,
  })
  const tenantId = 'tenant-locale-404'
  const hostname = engine.allocatePlatformSubdomain(tenantId, 'locale-pages')
  await engine.publishStaticRelease({
    tenantId,
    releaseId: 'locale-404-release',
    trustLevel: 'T1',
    servingState: 'NORMAL',
    files: { 'index.html': html('ROOT_HOME'), ...files },
  })
  return (pathname: string, method: 'GET' | 'HEAD' = 'GET') =>
    engine.handleStorefrontRequest({ hostname, pathname, method })
}

describe('C5/C7 published missing pages at the storefront gateway', () => {
  it.each([
    ['/zh-CN/absent/path', 'zh-CN', simplified404],
    ['/zh-TW/absent/path', 'zh-TW', traditional404],
  ])('serves the published localized error for %s with 404 status', async (path, locale, marker) => {
    const request = await publish({
      '404.html': html(root404),
      [`${locale}/404.html`]: html(marker),
      [`${locale}/exists/index.html`]: html(availablePage),
    })
    const get = await request(path)
    const head = await request(path, 'HEAD')
    expect(get.status).toBe(404)
    expect(get.body).toContain(marker)
    expect(get.body).not.toContain(root404)
    expect(head.status).toBe(404)
    expect(head.headers).toEqual(get.headers)
    expect(head.body).toBe('')
    const existing = await request(`/${locale}/exists`)
    expect(existing.status).toBe(200)
    expect(existing.body).toContain(availablePage)
  })

  it.each(['/absent', '/zz/absent', '/zh-TW/absent'])(
    'falls back to the root error when %s has no published language match',
    async (path) => {
      const request = await publish({
        '404.html': html(root404),
        'zh-CN/404.html': html(simplified404),
      })
      const response = await request(path)
      expect(response.status).toBe(404)
      expect(response.body).toContain(root404)
      expect(response.body).not.toContain(simplified404)
    },
  )

  it('returns the built-in 404 when neither requested nor default error was published', async () => {
    const request = await publish({ 'zh-CN/404.html': html(simplified404) })
    const get = await request('/zh-TW/absent')
    const head = await request('/zh-TW/absent', 'HEAD')
    expect(get.status).toBe(404)
    expect(get.body).toContain('404 Not Found')
    expect(get.body).not.toContain(simplified404)
    expect(head.status).toBe(get.status)
    expect(head.headers).toEqual(get.headers)
    expect(head.body).toBe('')
  })
})
