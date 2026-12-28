// Support asks a merchant for one code: the help page and company settings show the form Ops searches.
import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

const session = { tenantId: 'f0280000-0000-4000-8000-000000000001', userId: 'f0280000-0000-4000-8000-000000000002' }
vi.mock('@/server/db', () => ({ getDb: async () => Promise.reject(new Error('no database')) }))
vi.mock('@/server/session', () => ({ currentSession: async () => session, requireSession: async () => session }))
vi.mock('@/server/demo-workspace-guard', () => ({ isUnprovisionedLocalDemoSession: async () => false }))
vi.mock('@/server/member-may', () => ({ memberMay: async () => false }))
vi.mock('next/headers', () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh() {}, push() {}, replace() {} }), usePathname: () => '/help' }))
vi.mock('next-intl/server', () => ({
  getLocale: async () => 'en',
  getRequestConfig: (config: unknown) => config,
  getTranslations: async () => (key: string) => key,
}))
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: { children: ReactNode }) => children }))

import { buildAssetUploadWorkspaceContext } from '@/app/assets/upload/asset-upload-model'
import HelpCenterPage from '@/app/help/page'
import ProfilePage from '@/app/settings/profile-brand/page'
import { makeShortCode } from '@/app/settings/verification/verification-model'

const code = makeShortCode(session.tenantId, 'TNT')

describe('workspace code', () => {
  it.each([
    ['the help page', HelpCenterPage],
    ['company settings', ProfilePage],
  ])('is shown on %s', async (_name, Page) => {
    const html = renderToStaticMarkup((await Page()) as never)
    expect(html).toContain('Workspace code')
    expect(html).toContain(code)
    expect(html).not.toContain(session.tenantId)
  })

  it('is the same code on the upload page', () => {
    const { workspaceRef } = buildAssetUploadWorkspaceContext({ rawTenantId: session.tenantId.toUpperCase() })
    expect(workspaceRef).toBe(code.replace('TNT-', 'WSP-'))
  })
})
