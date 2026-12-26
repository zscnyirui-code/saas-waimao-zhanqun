// @vitest-environment happy-dom
// B3-09: when a release goes live but some brand sites could not be updated, the Releases console says which ones,
// in the merchant's language, instead of looking like a plain success.
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { type SiteReleaseRowView, SiteReleasesConsole } from '@/app/site/releases/site-releases-console'

const release = (version: number, status: string): SiteReleaseRowView => ({
  id: `00000000-0000-4000-8000-00000000000${version}`,
  version,
  status,
  qaStatus: 'PASSED',
  blockingCount: 0,
  warningCount: 0,
  rollbackOfId: null,
  rollbackOfVersion: null,
  publishedAt: '2026-12-01T08:00:00.000Z',
  createdAt: '2026-12-01T08:00:00.000Z',
})
const snapshot = {
  site: { id: 'site-1', defaultLocale: 'en', locales: ['en'], currentReleaseId: release(2, 'LIVE').id, draftPageCount: 1 },
  releases: [release(2, 'LIVE'), release(1, 'SUPERSEDED')],
}
const NAMES = ['Northlight', 'Blocked & Co']
const CJK = /[\u4e00-\u9fff]/

describe('Releases console after a release that left brand sites behind', () => {
  let host: HTMLDivElement
  let reactRoot: Root
  let answers: Record<string, unknown>[] = []
  const calls: string[] = []

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    calls.length = 0
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? 'GET'} ${url}`)
      if (init?.method !== 'POST') return Response.json(snapshot)
      return Response.json({ ok: true, release: release(3, 'LIVE'), ...answers.shift() })
    })
    host = document.createElement('div')
    document.body.append(host)
    reactRoot = createRoot(host)
  })
  afterEach(async () => {
    await act(async () => reactRoot.unmount())
    host.remove()
    vi.unstubAllGlobals()
  })

  const render = (locale: string) => act(async () => reactRoot.render(h(SiteReleasesConsole, { locale, initialSnapshot: snapshot })))
  const press = (action: string) =>
    act(async () => {
      const button = host.querySelector<HTMLButtonElement>(`[data-release-action="${action}"]`)
      expect(button, action).not.toBeNull()
      button?.click()
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
  const announced = () => [...host.querySelectorAll<HTMLElement>('[role="alert"], [role="status"]')]
  const warnings = () => announced().filter((node) => NAMES.some((name) => node.textContent?.includes(name)))

  for (const action of ['publish', 'rollback']) {
    for (const locale of ['en', 'zh-CN']) {
      it(`${action} in ${locale} warns with the names, and the next clean release clears the warning`, async () => {
        answers = [{ failedBrandSites: NAMES }, {}]
        await render(locale)
        await press(action)
        expect(calls).toEqual([action === 'publish' ? 'POST /api/releases' : `POST /api/releases/${release(1, '').id}/rollback`])
        // the release itself did go live
        expect(host.querySelector('[data-release-current-version]')?.textContent).toContain('v3')

        const [warning, ...rest] = warnings()
        expect(warning, 'a warning naming the brand sites').toBeDefined()
        expect(rest).toEqual([])
        const text = warning?.textContent ?? ''
        for (const name of NAMES) expect(text).toContain(name)
        expect(warning?.closest('[hidden], [aria-hidden="true"], .sr-only, .hidden')).toBeNull()
        // it reads as a sentence in the merchant's language, not just a list of names or a field name
        const sentence = NAMES.reduce((left, name) => left.replace(name, ''), text)
        if (locale === 'en') {
          expect(sentence).toMatch(/brand/i)
          expect(sentence).not.toMatch(CJK)
        } else {
          expect(sentence).toMatch(/品牌/)
        }
        expect(sentence).not.toContain('failedBrandSites')
        // warning styling, not the green used for success
        expect(warning?.outerHTML).not.toMatch(/\b(?:bg|text|border)-ok\b/)

        await press('publish')
        expect(calls).toHaveLength(2)
        expect(warnings()).toEqual([])
      })
    }
  }

  it.each([{}, { failedBrandSites: [] }])('shows no warning when every brand site was updated (%j)', async (answer) => {
    answers = [answer, answer]
    await render('en')
    for (const action of ['publish', 'rollback']) {
      await press(action)
      expect(host.querySelectorAll('[role="alert"]')).toHaveLength(0)
      expect(announced().filter((node) => /brand/i.test(node.textContent ?? ''))).toEqual([])
    }
    expect(calls).toHaveLength(2)
  })
})
