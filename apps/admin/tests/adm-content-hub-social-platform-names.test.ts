// 内容中心拆出来的社媒帖子显示平台名称，不显示库里存的类型代码
import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

vi.mock('@/server/session', () => ({ requireSession: async () => ({ tenantId: 't', userId: 'u', role: 'OWNER' }) }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: { children: ReactNode }) => children }))
vi.mock('@/server/r3-marketing-store', () => ({
  loadF6ContentHubWorkspace: async () => ({
    confirmedFacts: [],
    kbEntries: [],
    policy: { publishMode: 'ONE_CLICK_CONFIRM', monthlyCap: 4, standingGrantActive: false },
    publishedThisMonth: 0,
    enabledContentLocales: ['en'],
    siteDefaultLocale: 'en',
    manuallyConfirmedCount: 0,
    articles: [
      {
        id: 'a1',
        contentKind: 'APPLICATION_GUIDE',
        slug: 'art-1',
        locale: 'en',
        title: 'Guide',
        summary: 'Summary',
        bodyMarkdown: 'Body',
        status: 'DRAFT',
        factVerified: false,
        gatedDownload: false,
        leadCaptureCount: 0,
        citedFacts: [],
        citedKbEntries: [],
        socialPosts: ['LINKEDIN', 'FACEBOOK', 'INSTAGRAM', 'X'].map((platform) => ({ id: platform, platform, postCopy: 'Copy', status: 'DRAFT' })),
      },
    ],
  }),
}))

import ContentHubPage from '@/app/marketing/content-hub/page'

describe('content hub social posts', () => {
  it('names the platform instead of showing the stored code', async () => {
    const html = renderToStaticMarkup(createElement('div', null, await ContentHubPage({ searchParams: Promise.resolve({}) })))
    for (const name of ['LinkedIn', 'Facebook', 'Instagram', '>X<']) expect(html).toContain(name)
    expect(html).not.toMatch(/LINKEDIN|FACEBOOK|INSTAGRAM/)
  })
})
