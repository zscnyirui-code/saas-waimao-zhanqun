// @vitest-environment happy-dom
// Batch 33: after publishing, the merchant gets the site address with a button; release id and path stay folded.
import { MESSAGES } from '@platform/i18n'
import { NextIntlClientProvider } from 'next-intl'
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { demoHomePage, requiredBlockIdsOf } from '@/app/editor/demo-page'
import { EditorClient } from '@/app/editor/editor-client'
import { SiteReleasesConsole } from '@/app/site/releases/site-releases-console'
import drawerCopy from '@/components/ui/notification-drawer-messages.en.json'
import { toNotificationViewItems } from '@/components/ui/notification-drawer-model'

vi.mock('@puckeditor/core', () => ({ Puck: () => null }))
vi.mock('@/app/editor/ai-panel', () => ({ AiPanel: () => null }))
vi.mock('@/app/editor/theme-panel', () => ({ ThemePanel: () => null }))
vi.mock('@/app/editor/locale-coverage', () => ({ LocaleCoverage: () => null }))
vi.mock('@/app/editor/actions', () => ({}))
vi.mock('@/app/editor/publish-action', () => ({
  publishReleaseAction: async () => ({
    ok: true,
    version: 1,
    releaseId: 'release-0001',
    status: 'LIVE',
    storagePrefix: 'releases/t/release-0001/',
    artifactMode: 'static_root',
    hostname: 'shop.sites.example.test',
  }),
}))

it('shows the address with an open button and folds the technical details away', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('fetch', async () => Response.json({ code: 'not_found' }, { status: 404 }))
  ;(window as unknown as { happyDOM: { setViewport: (size: { width: number; height: number }) => void } }).happyDOM.setViewport({ width: 390, height: 844 })
  const page = demoHomePage('en')
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  const editor = h(EditorClient, {
    initialPage: page,
    locale: 'en',
    requiredBlockIds: requiredBlockIdsOf(page),
    persisted: { siteId: '00000000-0000-4000-8000-000000000001', pageId: '00000000-0000-4000-8000-000000000002', draftVersion: 1 },
  })
  await act(async () => root.render(h(NextIntlClientProvider, { locale: 'en', messages: MESSAGES.en, timeZone: 'UTC' } as never, editor)))
  const publish = [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === MESSAGES.en.editor.publish)
  expect(publish, host.textContent ?? '').toBeTruthy()
  await act(async () => publish?.click())
  await vi.waitFor(() => expect(host.querySelector('[data-publish-status="ok"]')).toBeTruthy())
  const open = host.querySelector('[data-publish-status="ok"] a[data-publish-open-site]')
  expect(open?.getAttribute('href')).toBe('https://shop.sites.example.test')
  expect(open?.textContent).toBe('Open your website')
  const details = host.querySelector('[data-publish-status="ok"] details')
  expect(details?.hasAttribute('open')).toBe(false)
  expect(details?.textContent).toContain('release-0001')
  expect(details?.querySelector('[data-publish-storage-prefix]')).toBeTruthy()
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

it('the release console says that publishing worked and opens the site', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('fetch', async () =>
    Response.json({
      ok: true,
      release: {
        id: 'r2',
        version: 2,
        status: 'LIVE',
        qaStatus: 'PASSED',
        blockingCount: 0,
        warningCount: 0,
        rollbackOfId: null,
        rollbackOfVersion: null,
        publishedAt: '2026-12-28T00:00:00Z',
        createdAt: '2026-12-28T00:00:00Z',
      },
    }),
  )
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  await act(async () => root.render(h(SiteReleasesConsole, { locale: 'en', siteHostname: 'shop.sites.example.test' })))
  expect(host.querySelector('[data-publish-status="ok"]')).toBeNull()
  await act(async () => host.querySelector<HTMLButtonElement>('[data-release-action="publish"]')?.click())
  const result = host.querySelector('[data-publish-status="ok"]')
  expect(result?.getAttribute('role')).toBe('status')
  expect(result?.textContent).toContain('Version v2 is live')
  expect(result?.textContent).toContain('shop.sites.example.test')
  const open = result?.querySelector('a[data-publish-open-site]')
  expect(open?.getAttribute('href')).toBe('https://shop.sites.example.test')
  expect(open?.textContent).toBe('Open your website')
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

it('the bell calls a buyer reply a reply, not a new inquiry', () => {
  const inquiry = { id: '00000000-0000-4000-8000-000000000009', country: 'DE', product: null, quantity: null }
  const titles = (eventType: string) =>
    toNotificationViewItems([{ id: 'n', eventType, createdAt: '2026-12-28T00:00:00Z', readAt: null, inquiry }], drawerCopy, 'en')[0]?.title
  expect(titles('inquiry.buyer_replied')).toBe('Buyer replied')
  expect(titles('inquiry.received')).toContain('New inquiry')
})
