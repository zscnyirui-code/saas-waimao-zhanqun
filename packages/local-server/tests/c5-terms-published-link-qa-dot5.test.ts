import type { PageData } from '@platform/sitespec'
import { beforeAll, describe, expect, it } from 'vitest'
import { createLocalPlatformCluster } from '../src/index.ts'

const host = 'meridian-lighting.sites.platform.local'
const route = '/buyer-agreement'
const homeBody = '商用照明展示首頁'
const termsBody = 'Meridian Lighting merchant document, edition 17.'

function page(id: string, title: string, text: string): PageData {
  return {
    root: { props: { title } },
    content: [
      {
        type: 'RichText',
        props: { id, _v: 1, width: 'normal', content: { blocks: [{ type: 'p', children: [{ text }] }] } },
      },
    ],
  }
}

describe('C5: follow a published merchant terms link through the storefront Worker', () => {
  const cluster = createLocalPlatformCluster({ now: () => new Date('2026-12-01T10:00:00Z') })
  const get = (path: string) => cluster.fetch(new Request(`https://${host}${path}`))

  beforeAll(async () => {
    const ip = '192.0.2.37'
    const otp = await cluster.runtime.tenancy.requestLoginOtp({ email: 'owner@meridian.example', ip })
    const { owner, tenant } = await cluster.runtime.tenancy.registerWithOtp({
      challengeId: otp.challengeId,
      code: otp.codeForLocalDevOnly ?? '',
      userId: 'merchant-terms-owner',
      tenantName: 'Meridian Lighting',
      tenantSlug: 'meridian-lighting',
      idempotencyKey: 'merchant-terms-registration',
      ip,
    })
    const bearer = 'synthetic-terms-publisher'
    cluster.registerAdminBearerToken(bearer, { userId: owner.userId, tenantId: tenant.id, locale: 'en' })
    async function rpc(name: string, body: unknown) {
      const response = await cluster.fetch(
        new Request(`https://admin.platform.local/api/rpc/${name}`, {
          method: 'POST',
          headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' },
          body: JSON.stringify(body),
        }),
      )
      expect(await response.json(), name).toMatchObject({ ok: true })
      expect(response.status, name).toBe(200)
    }

    // Only the home has a zh-TW source. Fallback must reach the merchant's document, not a generated template.
    await rpc('editor.createPage', { pageType: 'HOME', route: '/', locale: 'zh-TW', initialData: page('showroom', '燈具展示', homeBody) })
    await rpc('editor.createPage', { pageType: 'TERMS', route, locale: 'en', initialData: page('agreement', 'Buyer agreement', termsBody) })
    await rpc('site.compileAndPublish', { domainHostname: host, industry: 'lighting' })
  })

  async function html(path: string) {
    const response = await get(path)
    expect(response.status, path).toBe(200)
    expect(response.headers.get('content-type'), path).toContain('text/html')
    return response.text()
  }

  it.each([
    ['/', 'Terms of Use', route],
    ['/en', 'Terms of Use', route],
    ['/zh-TW', '條款', `/zh-TW${route}`],
  ])('follows the actual footer link from %s to the authored body', async (start, label, expected) => {
    const home = await html(start)
    expect(home).toContain(homeBody)
    const footer = home.match(/<footer\b[^>]*>([\s\S]*?)<\/footer>/i)?.[1] ?? ''
    const links = [...footer.matchAll(/<a\b[^>]*\bhref="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)]
      .filter(([, , text]) => text?.replace(/<[^>]+>/g, '').trim() === label)
      .map(([, href]) => href)
    expect(links).toEqual([expected])
    const [href] = links
    if (!href) throw new Error(`Missing terms link on ${start}`)
    const target = await html(href)
    expect(target.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i)?.[1]).toContain(termsBody)
  })

  it('also serves the direct default alias, without mirroring a localized terms path under it', async () => {
    const alias = await html(`/en${route}`)
    expect(alias.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i)?.[1]).toContain(termsBody)
    expect((await get(`/en/zh-TW${route}`)).status).toBe(404)
  })
})
