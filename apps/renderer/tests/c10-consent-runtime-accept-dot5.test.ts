// @vitest-environment happy-dom
// @vitest-environment-options {"settings":{"disableJavaScriptFileLoading":true,"disableCSSFileLoading":true,"enableJavaScriptEvaluation":false,"handleDisabledFileLoadingAsSuccess":true}}
/// <reference lib="dom" />
import { runInNewContext } from 'node:vm'
import type { SiteSettings } from '@platform/sitespec'
import { describe, expect, it, vi } from 'vitest'
import { buildDemoCompileInput } from '../src/demo-site.ts'
import { createStaticSiteRenderer } from '../src/index.ts'

const GA4 = 'G-TEST123456'
const PIXEL = '123456789012'
const locales = [
  { locale: 'en', file: 'index.html' },
  { locale: 'zh-CN', file: 'zh-CN/index.html' },
] as const

function build(analytics: SiteSettings['analytics']) {
  const demo = buildDemoCompileInput()
  return createStaticSiteRenderer().compileStaticSiteRelease({
    ...demo,
    site: { ...demo.site, settings: { ...demo.site.settings, defaultLocale: 'en', analytics } },
  })
}

function openPage(artifact: ReturnType<typeof build>, pagePath: string) {
  const html = artifact.files[pagePath]?.content
  if (!html) throw new Error('missing published page ' + pagePath)
  const doc = new DOMParser().parseFromString(html, 'text/html')
  // Only the artifact referenced by the emitted page can run. No script is
  // allowed to download or execute, including after the consent button is clicked.
  const references = [...doc.querySelectorAll('script[src]')].map((node) => node.getAttribute('src'))
  expect(references).toEqual([expect.stringMatching(/^\/assets\/site\.[a-f0-9]+\.js$/)])
  const path = references[0]?.slice(1)
  expect(path).toBe(artifact.hashedInteractiveJsPath)
  const js = path ? artifact.files[path]?.content : undefined
  if (!js) throw new Error('the page refers to a missing local script')
  const requestedScripts: { src: string | null; pixelId: string | null }[] = []
  const append = vi.spyOn(doc.head, 'appendChild').mockImplementation((node) => {
    const resource = node as Element
    expect(resource.tagName).toBe('SCRIPT')
    requestedScripts.push({ src: resource.getAttribute('src'), pixelId: resource.getAttribute('data-meta-pixel-id') })
    return node
  })
  const request = vi.fn(() => {
    throw new Error('no real external request is allowed in this test')
  })
  const realm: { dataLayer?: ArrayLike<unknown>[] } = {}
  const banner = doc.querySelector<HTMLElement>('[data-cookie-consent-banner]')
  const accept = banner?.querySelector<HTMLButtonElement>('[data-consent-accept]')
  const reject = banner?.querySelector<HTMLButtonElement>('[data-consent-reject]')
  runInNewContext(js, { document: doc, window: realm, fetch: request, XMLHttpRequest: request }, { timeout: 1000 })
  return { doc, banner, accept, reject, requestedScripts, realm, request, restore: () => append.mockRestore() }
}

describe('C10-02 | actual events in the emitted site gate optional scripts', () => {
  it('emits neither a consent banner nor optional script requests by default in both languages', () => {
    const artifact = build({})
    for (const { locale, file } of locales) {
      const page = openPage(artifact, file)
      try {
        expect(page.doc.documentElement.lang).toBe(locale)
        expect(page.banner).toBeNull()
        expect(page.requestedScripts).toEqual([])
        expect(page.realm.dataLayer).toBeUndefined()
        expect(page.request).not.toHaveBeenCalled()
      } finally {
        page.restore()
      }
    }
  })

  it.each([
    { name: 'GA4 only', ga4: GA4, pixel: undefined },
    { name: 'Meta only', ga4: undefined, pixel: PIXEL },
    { name: 'both providers', ga4: GA4, pixel: PIXEL },
  ])('requests configured scripts once on acceptance and none on refusal: $name', ({ ga4, pixel }) => {
    const artifact = build({ ...(ga4 ? { ga4MeasurementId: ga4 } : {}), ...(pixel ? { metaPixelId: pixel } : {}) })
    const expected = [
      ...(ga4 ? [{ src: 'https://www.googletagmanager.com/gtag/js?id=' + ga4, pixelId: null }] : []),
      ...(pixel ? [{ src: 'https://connect.facebook.net/en_US/fbevents.js', pixelId: pixel }] : []),
    ]
    for (const { locale, file } of locales) {
      const declined = openPage(artifact, file)
      const accepted = openPage(artifact, file)
      try {
        for (const page of [declined, accepted]) {
          expect(page.doc.documentElement.lang).toBe(locale)
          expect(page.banner?.hidden).toBe(false)
          expect(page.requestedScripts).toEqual([])
          expect(page.realm.dataLayer).toBeUndefined()
          expect(page.accept).toBeTruthy()
          expect(page.reject).toBeTruthy()
        }
        declined.reject?.click()
        expect(declined.banner?.hidden).toBe(true)
        expect(declined.requestedScripts).toEqual([])
        expect(declined.realm.dataLayer).toBeUndefined()
        accepted.accept?.click()
        expect(accepted.banner?.hidden).toBe(true)
        expect(accepted.requestedScripts).toEqual(expected)
        accepted.accept?.click()
        expect(accepted.requestedScripts).toEqual(expected)
        const analyticsCalls = accepted.realm.dataLayer?.map((entry) => Array.from(entry))
        expect(analyticsCalls).toEqual(
          ga4
            ? [
                ['js', expect.anything()],
                ['config', ga4],
              ]
            : undefined,
        )
        expect(declined.request).not.toHaveBeenCalled()
        expect(accepted.request).not.toHaveBeenCalled()
      } finally {
        declined.restore()
        accepted.restore()
      }
    }
  })
})
