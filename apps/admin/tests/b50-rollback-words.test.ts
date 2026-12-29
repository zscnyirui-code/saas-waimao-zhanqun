// @vitest-environment happy-dom
// Batch 50: before the click the release screens say what a rollback brings back and what stays as it is now; after it
// they say which version is live, link the site and say what happened to the drafts.
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { RollbackConfirmDialog } from '@/app/site/releases/qa/rollback-confirm-dialog'
import { rollbackWords } from '@/app/site/releases/rollback-words'
import { type SiteReleaseRowView, SiteReleasesConsole } from '@/app/site/releases/site-releases-console'

const release = (version: number, status: string, rollbackOfVersion: number | null = null): SiteReleaseRowView => ({
  id: `2d000000-0000-4000-8000-00000000000${version}`,
  version,
  status,
  qaStatus: 'PASSED',
  blockingCount: 0,
  warningCount: 0,
  rollbackOfId: null,
  rollbackOfVersion,
  publishedAt: '2026-12-29T10:00:00.000Z',
  createdAt: '2026-12-29T10:00:00.000Z',
})
const snapshot = {
  site: { id: 's', defaultLocale: 'en', locales: ['en'], currentReleaseId: release(2, 'LIVE').id, draftPageCount: 3 },
  releases: [release(2, 'LIVE'), release(1, 'SUPERSEDED')],
}

afterEach(() => vi.unstubAllGlobals())

describe('batch 50: rolling back says what it does', () => {
  it.each([
    ['en', 'Products', 'contact details', 'stay as they are now'],
    ['zh-CN', '产品', '联系方式', '仍按现在的内容'],
  ])('says beside the button, in %s, what comes back and what stays', (locale, products, contact, stays) => {
    const html = renderToStaticMarkup(h(SiteReleasesConsole, { locale, initialSnapshot: snapshot }))
    const scope = rollbackWords(locale).scope
    for (const word of [products, contact, stays]) expect(scope).toContain(word)
    expect(html).toContain(scope)
    // tied to the button for screen readers
    const id = html.match(/<p id="([^"]+)" data-rollback-scope/)?.[1]
    expect(id).toBeTruthy()
    expect(html).toContain(`aria-describedby="${id}"`)
    // a role that cannot roll back has no button and needs no such note
    expect(renderToStaticMarkup(h(SiteReleasesConsole, { locale, initialSnapshot: snapshot, canPublish: false }))).not.toContain('data-rollback-scope')
  })

  it.each(['en', 'zh-CN'])('says after the click which version is live, with the site and the drafts (%s)', async (locale) => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const fetchMock = vi.fn(async () => Response.json({ ok: true, release: release(3, 'LIVE', 1) }))
    vi.stubGlobal('fetch', fetchMock)
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    await act(async () => root.render(h(SiteReleasesConsole, { locale, initialSnapshot: snapshot, siteHostname: 'shop.sites.example.test' })))
    await act(async () => host.querySelector<HTMLButtonElement>('[data-release-action="rollback"]')?.click())
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const done = host.querySelector('[data-rollback-status="ok"]')
    expect(done?.getAttribute('role')).toBe('status')
    expect(done?.textContent).toContain(rollbackWords(locale).live(3, 1))
    expect(done?.textContent).toContain(rollbackWords(locale).drafts)
    expect(done?.querySelector('a')?.getAttribute('href')).toBe('https://shop.sites.example.test')
    await act(async () => root.unmount())
    host.remove()
  })

  it.each(['en', 'zh-CN'] as const)('says the same in the release check dialog (%s)', (locale) => {
    const html = renderToStaticMarkup(
      h(RollbackConfirmDialog, {
        locale,
        selectedRelease: release(1, 'SUPERSEDED') as never,
        preflight: { eligible: true, confirmToken: 'v1' } as never,
        open: true,
        submitting: false,
        serverError: null,
        onOpenChange: () => {},
        onExecuteRollback: async () => {},
        onRefreshSnapshots: () => {},
      }),
    )
    expect(html).toContain(rollbackWords(locale).scope)
  })

  it.each([
    ['en', /menu, languages/, /Publishing also brings back today's menu, languages and page titles/],
    ['zh-CN', /菜单、语言/, /再次发布时，菜单、语言和页面标题也会回到现在的设置/],
  ])('leaves menu and languages out for a version that did not record them (%s)', async (locale, kept, next) => {
    const old = { ...release(1, 'SUPERSEDED'), recordsSite: false }
    const only = renderToStaticMarkup(h(SiteReleasesConsole, { locale, initialSnapshot: { ...snapshot, releases: [release(2, 'LIVE'), old] } })).replaceAll(
      '&#x27;',
      "'",
    )
    expect(only).toContain(rollbackWords(locale, false).scope)
    expect(rollbackWords(locale, false).scope).not.toMatch(kept)
    expect(rollbackWords(locale).scope).toMatch(kept)
    expect(rollbackWords(locale, false).drafts).not.toMatch(next)
    expect(rollbackWords(locale).drafts).toMatch(next)
    // with both kinds listed, the older version says so beside its own button
    const mixed = renderToStaticMarkup(
      h(SiteReleasesConsole, { locale, initialSnapshot: { ...snapshot, releases: [release(3, 'LIVE'), release(2, 'SUPERSEDED'), old] } }),
    ).replaceAll('&#x27;', "'")
    expect(mixed.split(rollbackWords(locale).keeps)).toHaveLength(2)

    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ ok: true, release: release(3, 'LIVE', 1) })),
    )
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    await act(async () => root.render(h(SiteReleasesConsole, { locale, initialSnapshot: { ...snapshot, releases: [release(2, 'LIVE'), old] } })))
    await act(async () => host.querySelector<HTMLButtonElement>('[data-release-action="rollback"]')?.click())
    const done = host.querySelector('[data-rollback-status="ok"]')?.textContent
    expect(done).toContain(rollbackWords(locale, false).drafts)
    expect(done).not.toMatch(next)
    await act(async () => root.unmount())
    host.remove()
  })
})
