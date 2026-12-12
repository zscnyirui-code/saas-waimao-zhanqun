import type { PageData } from '@platform/sitespec'
import { describe, expect, it } from 'vitest'
import { createLocalPlatformCluster } from '../src/index.ts'

const bearer = 'synthetic-publisher-alias-test'
const storefront = 'https://acme-locale.sites.platform.local'
const homeTitle = '繁體工業照明首頁'
const home: PageData = {
  root: {
    props: { title: homeTitle, description: '商用及工業照明製造商。' },
  },
  content: [
    {
      type: 'Hero',
      props: {
        id: 'locale-alias-hero',
        _v: 1,
        headline: homeTitle,
        subheadline: '商用及工業照明服務。',
        media: { kind: 'none' },
        align: 'start',
      },
    },
    {
      type: 'InquiryForm',
      props: {
        id: 'locale-alias-inquiry',
        _v: 1,
        title: '產品詢價',
        extraFields: ['company', 'country'],
        submitLabel: '送出詢價',
        successMessage: '感謝您的詢問。',
        consentText: '提交即表示您同意處理本次詢價。',
      },
    },
  ],
}

async function publishTraditionalHome() {
  const cluster = createLocalPlatformCluster({
    now: () => new Date('2026-11-28T06:00:00.000Z'),
  })
  const ip = '203.0.113.25'
  const userId = 'user-publisher-locale-alias'
  const challenge = await cluster.runtime.tenancy.requestLoginOtp({
    email: 'publisher-locale@acme-lighting.example',
    ip,
  })
  const reg = await cluster.runtime.tenancy.registerWithOtp({
    challengeId: challenge.challengeId,
    code: challenge.codeForLocalDevOnly ?? '',
    userId,
    tenantName: 'Acme Locale Lighting',
    tenantSlug: 'acme-locale-lighting',
    idempotencyKey: 'test-publisher-locale-register',
    ip,
  })
  cluster.registerAdminBearerToken(bearer, { userId: reg.owner.userId, tenantId: reg.tenant.id, locale: 'en' })

  async function rpc(name: string, data: unknown) {
    const response = await cluster.fetch(new Request(`https://admin.platform.local/api/rpc/${name}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' },
      body: JSON.stringify(data),
    }))
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ ok: true })
  }

  await rpc('editor.createPage', {
    pageId: '00000000-0000-4000-8000-000000000101',
    pageType: 'HOME',
    route: '/',
    sourceMode: 'TEMPLATE',
    locale: 'zh-TW',
    initialData: home,
  })
  await rpc('site.compileAndPublish', {
    domainHostname: 'acme-locale.sites.platform.local',
    industry: 'lighting',
  })
  return (path: string) => cluster.fetch(new Request(`${storefront}${path}`))
}

describe('published default-language aliases do not mirror translated paths', () => {
  it('serves root, default home alias and the directly published traditional Chinese home', async () => {
    const get = await publishTraditionalHome()
    for (const path of ['/', '/en', '/zh-TW']) {
      const response = await get(path)
      expect(response.status, path).toBe(200)
      expect(await response.text(), path).toContain(homeTitle)
    }
    for (const path of ['/contact', '/en/contact', '/zh-TW/contact']) {
      expect((await get(path)).status, path).toBe(200)
    }
  })

  it('does not publish a second default prefix before a translated home or nested route', async () => {
    const get = await publishTraditionalHome()
    for (const path of ['/en/zh-TW', '/en/zh-TW/contact']) {
      expect((await get(path)).status, path).toBe(404)
    }
  })
})
