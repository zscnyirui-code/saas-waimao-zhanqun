// J2-03: only compile a synthetic storefront. No link is followed and no provider is contacted.
import type { SiteSettings } from '@platform/sitespec'
import { describe, expect, it } from 'vitest'
import { buildDemoCompileInput } from '../src/demo-site.ts'
import { createStaticSiteRenderer } from '../src/index.ts'

type Profiles = SiteSettings['footer']['social']
const profiles: Profiles = [
  { platform: 'youtube', url: 'https://video.example/@workshop?list=72&lang=en#clips' },
  { platform: 'linkedin', url: 'https://profile.example/company/workshop/' },
]

function homeFooter(social: Profiles) {
  const input = buildDemoCompileInput()
  const settings = input.site.settings
  const site = { ...input.site, settings: { ...settings, footer: { ...settings.footer, social } } }
  const artifact = createStaticSiteRenderer().compileStaticSiteRelease({ ...input, site })
  const html = artifact.files['index.html']?.content ?? ''
  const footer = html.match(/<footer\b[^>]*>([\s\S]*?)<\/footer>/i)?.[1]
  if (!footer) throw new Error('Missing compiled home-page footer')
  return footer
}

function attribute(tag: string, name: string) {
  return tag.match(new RegExp(`\\s${name}=["']([^"']*)["']`, 'i'))?.[1]?.replaceAll('&amp;', '&') ?? ''
}

function anchors(footer: string) {
  return [...footer.matchAll(/(<a\b[^>]*>)([\s\S]*?)<\/a>/gi)].map(([, tag = '', content = '']) => ({
    href: attribute(tag, 'href'),
    target: attribute(tag, 'target'),
    rel: attribute(tag, 'rel'),
    text: content.replace(/<[^>]+>/g, '').trim(),
  }))
}

function externalResources(footer: string) {
  // An external <a href> is navigation, unlike a script, iframe, image, or resource hint.
  return [...footer.matchAll(/<(?:script|img|iframe|source|link|embed|object)\b[^>]*>/gi)]
    .map(([tag]) => tag)
    .filter((tag) => /\b(?:src|srcset|href|data)=["'](?:https?:)?\/\//i.test(tag))
}

describe('C1: merchant-configured social profiles in compiled storefront footers', () => {
  it('keeps each configured URL and its readable platform name in merchant order', () => {
    const footer = homeFooter(profiles)
    const links = anchors(footer).filter(({ href }) => profiles.some(({ url }) => href === url))
    expect(links.map(({ href }) => href)).toEqual(profiles.map(({ url }) => url))
    expect(links.map(({ text }) => text.toLowerCase())).toEqual(['youtube', 'linkedin'])
    for (const link of links) {
      if (link.target === '_blank') expect(link.rel.split(/\s+/)).toContain('noopener')
    }
  })

  it('does not auto-load external resources for the configured profile links', () => {
    expect(externalResources(homeFooter(profiles))).toEqual([])
  })

  it('does not invent external profile links or load provider assets with an empty configuration', () => {
    const footer = homeFooter([])
    expect(anchors(footer).filter(({ href }) => /^(?:https?:)?\/\//i.test(href))).toEqual([])
    expect(externalResources(footer)).toEqual([])
  })

  it('continues to reject insecure profile URLs at compilation', () => {
    expect(() => homeFooter([{ platform: 'linkedin', url: 'http://profile.example/company/workshop/' }])).toThrow()
  })
})
