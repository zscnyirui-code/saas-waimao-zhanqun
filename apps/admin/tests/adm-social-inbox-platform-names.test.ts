// 社媒收件箱的消息卡片和平台筛选项显示平台名称，不显示库里存的类型代码
import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

const { locale } = vi.hoisted(() => ({ locale: { current: 'en' } }))
vi.mock('@/server/session', () => ({ requireSession: async () => ({ tenantId: 't', userId: 'u', role: 'OWNER' }) }))
vi.mock('next-intl/server', () => ({ getLocale: async () => locale.current }))
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: { children: ReactNode }) => children }))
vi.mock('@/server/f5-interactions-pg', async (actual) => ({
  ...(await actual<typeof import('@/server/f5-interactions-pg')>()),
  loadF5InteractionsWorkspace: async () => ({
    filter: { platform: 'ALL', kind: 'ALL', view: 'ACTIVE' },
    items: [
      {
        id: 'i1',
        platform: 'LINKEDIN',
        interactionKind: 'COMMENT',
        senderHandle: '@b',
        senderDisplayName: 'Buyer',
        bodyText: 'price?',
        intentTier: 'HIGH_INTENT',
        status: 'DRAFTED',
        aiReplyDraft: 'Draft',
      },
    ],
    rules: [],
    autoreplyGrant: { standingGrantActive: false },
    summary: { activeCount: 1, highIntentCount: 1, spamCount: 0, convertedCount: 0 },
    automationPausedBy: null,
    canManageAutoreplyGrant: false,
    canOperateInbox: true,
  }),
}))

import SocialInteractionsPage from '@/app/marketing/interactions/page'

describe('social inbox platform names', () => {
  it.each(['en', 'zh-CN'])('shows names, not codes, on the card and in the filter (%s)', async (lang) => {
    locale.current = lang
    const html = renderToStaticMarkup(createElement('div', null, await SocialInteractionsPage({ searchParams: Promise.resolve({}) })))
    expect(html).toContain('>LinkedIn</span>')
    for (const name of ['LinkedIn', 'Facebook', 'Instagram', 'YouTube', 'TikTok']) expect(html).toContain(`>${name}</option>`)
    expect(html).not.toMatch(/>(LINKEDIN|FACEBOOK|INSTAGRAM|YOUTUBE|TIKTOK)</)
  })
})
