// The page of a frozen or offline site speaks the language of the address that was asked for
import { createAdapterSuite } from '@platform/adapters'
import { CORE_BLOCKS, createRegistry } from '@platform/sitespec'
import { expect, it } from 'vitest'
import { createSiteEngine } from '../src/index.ts'

it('answers /zh-CN and /zh-TW in Chinese with the English line below, and everything else in English', async () => {
  const signingSecret = 'x'.repeat(32)
  const { edgeKv, storage, customDomain } = createAdapterSuite({ profile: 'local', signingSecret })
  const engine = createSiteEngine({
    edgeKv,
    storage,
    customDomain,
    blockRegistry: createRegistry(CORE_BLOCKS),
    platformSiteRootDomain: 'sites.neutral-host.test',
    adminControlPlaneDomain: 'admin.control-plane.test',
    signingSecret,
  })
  const hostname = engine.allocatePlatformSubdomain('tenant-words', 'words')
  await engine.publishStaticRelease({
    tenantId: 'tenant-words',
    releaseId: 'rel-1',
    trustLevel: 'T1',
    files: { 'index.html': { content: '<p>shop</p>', contentType: 'text/html; charset=utf-8' } },
  })
  const page = async (pathname: string, storedSiteState: 'FROZEN' | 'OFFLINE') => {
    const res = await engine.handleStorefrontRequest({ method: 'GET', hostname, pathname, storedSiteState })
    return `${res.status} ${res.body}`
  }
  for (const [path, state, lang, words] of [
    ['/zh-CN/products', 'OFFLINE', 'zh-CN', '本网站暂时下线'],
    ['/zh-TW', 'FROZEN', 'zh-TW', '本網站目前無法瀏覽'],
    ['/', 'OFFLINE', 'en', 'This site is temporarily offline'],
  ] as const) {
    const answer = await page(path, state)
    expect(answer.startsWith(state === 'FROZEN' ? '451' : '503')).toBe(true)
    expect(answer).toContain(`<html lang="${lang}">`)
    expect(answer).toContain(`<h1>${words}</h1>`)
    expect(answer).toContain(state === 'FROZEN' ? 'This site is currently unavailable' : 'This site is temporarily offline')
  }
})
