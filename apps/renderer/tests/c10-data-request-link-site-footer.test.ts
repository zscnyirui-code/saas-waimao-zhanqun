// C10-06: buyers can ask for access, correction or deletion through a page. The page (/privacy-center) is published on every merchant
// site, so the pages buyers actually land on (home, contact, privacy policy) must offer a way to it, in the page's own language.

import { describe, expect, it } from 'vitest'
import { buildDemoCompileInput } from '../src/demo-site.ts'
import { type CompileInput, createStaticSiteRenderer } from '../src/index.ts'

const compile = (withPrivacyCenter: boolean) => {
  const base = buildDemoCompileInput()
  const input: CompileInput = {
    ...base,
    site: { ...base.site, settings: { ...base.site.settings, defaultLocale: 'en', locales: ['en', 'zh-CN'] } },
    buyerPages: {
      brandName: 'Northlight',
      legalEntityName: 'Northlight Ltd.',
      ...(withPrivacyCenter ? { privacyCenter: { controllerName: 'Northlight Ltd.', processorName: 'Storefront Hosting', subProcessors: [] } } : {}),
    },
  }
  return createStaticSiteRenderer().compileStaticSiteRelease(input).files
}

const linksTo = (html: string | undefined, target: string) =>
  [...(html ?? '').matchAll(/<a\b[^>]*\bhref="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi)]
    .filter((m) => m[1] === target)
    .map((m) => (m[2] ?? '').replace(/<[^>]*>/g, '').trim())

describe('C10-06 data request page is reachable from the site pages', () => {
  it.each([
    { file: 'index.html', target: '/privacy-center#dsar', text: /data/i },
    { file: 'contact/index.html', target: '/privacy-center#dsar', text: /data/i },
    { file: 'privacy/index.html', target: '/privacy-center#dsar', text: /data/i },
    { file: 'zh-CN/index.html', target: '/zh-CN/privacy-center#dsar', text: /数据/ },
    { file: 'zh-CN/privacy/index.html', target: '/zh-CN/privacy-center#dsar', text: /数据/ },
  ])('$file links to $target', ({ file, target, text }) => {
    const files = compile(true)
    const page = files[`${target.slice(1).split('#')[0]}/index.html`]?.content
    expect(page).toContain('id="dsar"')
    const labels = linksTo(files[file]?.content, target)
    expect(labels).toHaveLength(1)
    expect(labels[0]).toMatch(text)
  })

  it('a site published without that page gets no dead link', () => {
    const files = compile(false)
    expect(files['privacy-center/index.html']).toBeUndefined()
    for (const file of ['index.html', 'zh-CN/index.html', 'privacy/index.html']) expect(files[file]?.content, file).not.toContain('privacy-center')
  })
})
