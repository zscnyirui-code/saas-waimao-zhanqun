// @vitest-environment happy-dom
// New-user walk on a phone: the inbox loads on open, the home release status is the stored one,
// and the insight country does not claim to come from the source address.
import { act, type ComponentType, createElement as h, isValidElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const site = vi.hoisted(() => ({ value: {} as Record<string, unknown> }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en', getTranslations: async () => (key: string) => key }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => {}, refresh: () => {}, replace: () => {} }) }))
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: { children: ReactNode }) => children }))
vi.mock('@/components/enforcement-notices', () => ({ EnforcementNotices: () => null }))
vi.mock('@/server/session', () => ({ requireSession: async () => ({ tenantId: ID, userId: ID }) }))
vi.mock('@/server/db', () => ({
  getDb: async () => ({ roles: [], asAuth: async () => undefined }),
}))
vi.mock('@/server/merchant-enforcement', () => ({ loadMerchantEnforcement: async () => ({ actions: [] }) }))
vi.mock('@/server/material-gaps', () => ({ loadMaterialGaps: async () => [] }))
vi.mock('@/server/api-http', () => ({ hasConfiguredDatabaseUrl: () => true, isValidUuid: () => true }))
vi.mock('@/server/role-gate', () => ({ roleGate: async () => null }))
vi.mock('@/server/member-may', () => ({ memberMay: async () => true, memberReads: async () => () => true, memberRole: async () => 'OWNER' }))
vi.mock('@/server/inquiry-follow-ups', () => ({ syncFollowUps: async () => undefined }))
vi.mock('@/server/home-dashboard-pg', () => ({
  canQueryAdminTenantBusinessData: () => true,
  loadAdminHomeLiveSnapshot: async () => ({
    todos: { unrepliedInquiries: 0, factsToConfirm: 0, postsToConfirm: 0, qaFailures: 0, expiring: 0 },
    stats: { inquiries7d: 0, conversionRate: null, quoted: 0, visitors7d: 0 },
    automation: { activeGrantsCount: 0, socialAccountsCount: 0 },
    site: site.value,
    recentInquiries: [],
  }),
}))

const ID = '11111111-1111-4111-8111-111111111199'

describe('home page', () => {
  it.each([
    [{ liveReleaseCount: 0, hasDraft: false }, 'No site draft yet'],
    [{ liveReleaseCount: 0, hasDraft: true }, 'Draft, not published'],
    [{ liveReleaseCount: 1, hasDraft: true }, 'LIVE'],
    [{ liveReleaseCount: 1, hasDraft: true, siteStatus: 'SUSPENDED' }, 'Suspended'],
  ])('release status is the stored one (%o)', async (value, words) => {
    const { default: HomePage } = await import('@/app/page')
    site.value = { productCount: 0, ...value }
    const host = document.createElement('div')
    host.innerHTML = renderToStaticMarkup((await HomePage()) as never)
    const label = [...host.querySelectorAll('span')].find((span) => span.textContent === 'Release status')
    expect(label?.nextElementSibling?.textContent).toBe(words)
  })
})

describe('phone inbox', () => {
  let root: Root | null = null
  const fetchMock = vi.fn(async (_url: string) => Response.json({ items: [], total: 0 }))
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('fetch', fetchMock)
    fetchMock.mockClear()
  })
  afterEach(async () => {
    await act(async () => root?.unmount())
    root = null
    document.body.innerHTML = ''
    vi.unstubAllGlobals()
  })

  async function open(width: number) {
    ;(window as unknown as { happyDOM: { setViewport: (v: { width: number }) => void } }).happyDOM.setViewport({ width })
    const { default: Page } = await import('@/app/inquiries/page')
    const tree = await Page({ searchParams: Promise.resolve({}) })
    const found: [ComponentType<never>, Record<string, unknown>][] = []
    const walk = (node: unknown) => {
      if (Array.isArray(node)) return node.forEach(walk)
      if (!isValidElement(node)) return
      const type = node.type as ComponentType<never>
      if (typeof type === 'function' && type.name.startsWith('MobileInquiries')) found.push([type, node.props as never])
      walk((node.props as { children?: unknown }).children)
    }
    walk(tree)
    const host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
    await act(async () => root?.render(h(found[0]?.[0] as never, found[0]?.[1] as never)))
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)))
    return host
  }

  it('reads the inquiries on open at phone width', async () => {
    const host = await open(390)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(host.querySelector('[data-view-state="empty"]')).not.toBeNull()
    expect(host.textContent).not.toContain('not loaded yet')
  })

  it('does not read a second time behind the desktop inbox', async () => {
    await open(1280)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('insight country', () => {
  it.each([
    ['en', 'Country'],
    ['zh-CN', '国家'],
  ])('does not say where it came from (%s)', async (locale, words) => {
    const messages = (await import(`@/components/inquiry-insight/${locale}.json`)).default
    expect(messages.country).toBe(words)
  })
})
