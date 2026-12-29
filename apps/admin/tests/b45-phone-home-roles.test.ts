// @vitest-environment happy-dom
// Batch 45: the phone home shows a role only the sections it may read, so no "saved" sits next to "your role cannot view".
import { describe, expect, it, vi } from 'vitest'

const may = vi.hoisted(() => ({ allowed: new Set<string>() }))
vi.mock('@/server/member-may', () => ({ memberMay: async (_s: unknown, permission: string) => may.allowed.has(permission) }))
vi.mock('@/components/mobile/mobile-auth-guard', () => ({ requireMobileSession: async () => ({ tenantId: 't', userId: 'u' }) }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: { children: unknown }) => children }))

import MobileHubPage from '@/app/mobile/page'

describe('phone home', () => {
  it('offers a member only the sections their role can read', async () => {
    may.allowed = new Set(['quote.create'])
    const page = (await MobileHubPage()) as unknown as { props: { children: { props: { may: unknown } } } }
    expect(page.props.children.props.may).toEqual({ quotes: true, sendQuote: false, facts: false, site: false })
  })
})
