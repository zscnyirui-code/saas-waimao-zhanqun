// @vitest-environment happy-dom
// /site/releases/qa: publishing runs the confirmed-fact check only, so the page must not report the other three areas as passed.
import { act, createElement as h, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Page from '@/app/site/releases/qa/page'

const mocks = vi.hoisted(() => ({ locale: 'en' }))
vi.mock('@/server/session', () => ({ requireSession: async () => ({ tenantId: 'demo', userId: 'demo' }) }))
vi.mock('@/server/demo-workspace-guard', () => ({ isUnprovisionedLocalDemoSession: async () => false }))
vi.mock('next-intl/server', () => ({ getLocale: async () => mocks.locale }))
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: { children: unknown }) => children }))

const RELEASE = 'aaaaaaaa-1111-4222-8333-444444444401'
const snapshot = {
  site: { id: RELEASE, defaultLocale: 'en', locales: ['en'], currentReleaseId: RELEASE, draftPageCount: 0 },
  releases: [{ id: RELEASE, version: 1, status: 'LIVE', qaStatus: 'PASSED', blockingCount: 0, warningCount: 0, createdAt: '2026-12-25T00:00:00Z' }],
}
// the shape readReleaseQaReport returns for a release that passed the database check
const passed = {
  releaseId: RELEASE,
  report: { id: RELEASE, source: 'BOUND', status: 'PASSED', blockingCount: 0, warningCount: 0, findings: [], hasMore: false },
}

describe('release QA areas that no check covers', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('fetch', async (url: string) => new Response(JSON.stringify(String(url).endsWith('/qa-report') ? passed : snapshot)))
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })
  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  })

  it.each([
    ['en', 'Pass', 'Not checked', /All four|budget violations/],
    ['zh-CN', '通过', '未检查', /四项质检维度全部通过|速度预算超标/],
  ] as const)('shows only the fact check as passed (%s)', async (locale, pass, notChecked, overclaim) => {
    mocks.locale = locale
    const page = (await Page()) as ReactElement
    await act(async () => root.render(h('div', null, page)))
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20))
    })

    const card = (dimension: string) => host.querySelector(`[data-qa-dimension="${dimension}"]`)
    expect(card('facts')?.getAttribute('data-dimension-state')).toBe('PASS')
    expect(card('facts')?.textContent).toContain(pass)
    for (const dimension of ['seo', 'compliance', 'performance']) {
      expect(card(dimension)?.getAttribute('data-dimension-state')).toBe('NOT_CHECKED')
      expect(card(dimension)?.textContent).toContain(notChecked)
    }
    expect(host.textContent).not.toMatch(overclaim)
  })
})
