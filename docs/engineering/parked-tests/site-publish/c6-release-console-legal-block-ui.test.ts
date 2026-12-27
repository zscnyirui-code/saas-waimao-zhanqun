// @vitest-environment happy-dom
// C6-02 / C6-04: "the workspace has not accepted the latest terms" blocks a publish. The release console must say so
// and offer the way to fix it, instead of the generic "check site setup and permissions" message.
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SiteReleasesConsole, type SiteReleasesSnapshotView } from '@/app/site/releases/site-releases-console'

const LIVE_ID = '2d000000-0000-4000-8000-000000000002'
const RECONSENT_URL = '/legal-hold?docs=TERMS%2CDPA&next=%2Fsite%2Freleases'
const snapshot: SiteReleasesSnapshotView = {
  site: { id: '2d000000-0000-4000-8000-000000000010', defaultLocale: 'en', locales: ['en'], currentReleaseId: LIVE_ID, draftPageCount: 3 },
  releases: [
    {
      id: LIVE_ID,
      version: 2,
      status: 'LIVE',
      qaStatus: 'PASSED',
      blockingCount: 0,
      warningCount: 0,
      rollbackOfId: null,
      rollbackOfVersion: null,
      publishedAt: '2026-12-14T08:00:00.000Z',
      createdAt: '2026-12-14T08:00:00.000Z',
    },
  ],
}

const MESSAGE = {
  en: 'Required legal agreements have unaccepted latest effective versions (Terms of Service, DPA).',
  'zh-CN': '必签协议有尚未接受的最新生效版本（服务条款、数据处理协议）。',
} as const
const GENERIC = { en: 'Could not complete release action.', 'zh-CN': '发布操作暂未完成' } as const

describe('release console: publish refused because the terms are not accepted', () => {
  let host: HTMLDivElement
  let root: Root
  const fetchSpy = vi.fn<typeof fetch>()

  beforeEach(() => {
    fetchSpy.mockReset()
    vi.stubGlobal('fetch', fetchSpy)
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })
  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  })

  const clickPublish = async (lang: 'en' | 'zh-CN') => {
    await act(async () => root.render(h(SiteReleasesConsole, { locale: lang, initialSnapshot: snapshot })))
    await act(async () => host.querySelector<HTMLButtonElement>('[data-release-action="publish"]')?.click())
    expect(fetchSpy).toHaveBeenCalledTimes(1)
  }
  const alertText = () => [...host.querySelectorAll('[role="alert"]')].map((el) => el.textContent ?? '').join('\n')

  for (const lang of ['en', 'zh-CN'] as const) {
    it(`${lang}: shows the server's reason and a link to accept the terms`, async () => {
      // same shape as POST /api/releases answers (see legal-resign-gate-enforce.test.ts)
      fetchSpy.mockResolvedValue(
        Response.json(
          { ok: false, code: 'legal_reconsent_required', message: MESSAGE[lang], issues: [MESSAGE[lang]], pendingDocs: [], reconsentUrl: RECONSENT_URL },
          { status: 403 },
        ),
      )
      await clickPublish(lang)
      expect(alertText()).toContain(MESSAGE[lang])
      expect(alertText()).not.toContain(GENERIC[lang])
      const link = host.querySelector<HTMLAnchorElement>('[role="alert"] a[href^="/legal-hold"]')
      expect(link?.getAttribute('href')).toBe(RECONSENT_URL)
      expect(link?.textContent?.trim()).toBeTruthy()
      if (lang === 'en') expect(link?.textContent).not.toMatch(/[\u4e00-\u9fff]/)
      expect(host.querySelector('[data-release-current-version]')?.textContent).toContain('v2')
    })
  }

  it('a role without publish permission still gets the permission message and no legal link', async () => {
    fetchSpy.mockResolvedValue(Response.json({ ok: false, code: 'forbidden' }, { status: 403 }))
    await clickPublish('en')
    expect(alertText()).toContain(GENERIC.en)
    expect(host.querySelector('a[href^="/legal-hold"]')).toBeNull()
  })

  it('never links outside the admin, whatever address the answer carries', async () => {
    fetchSpy.mockResolvedValue(
      Response.json({ ok: false, code: 'legal_reconsent_required', message: MESSAGE.en, reconsentUrl: 'https://evil.example/legal-hold' }, { status: 403 }),
    )
    await clickPublish('en')
    expect(host.querySelector('a[href*="evil.example"]')).toBeNull()
  })
})
