// C1 header / WCAG 2.2 AA: a decorative logo must not make the buyer's home link nameless.
import { expect, it } from 'vitest'
import { buildDemoCompileInput } from '../src/demo-site.ts'
import { createStaticSiteRenderer } from '../src/index.ts'

const assetId = '00000000-0000-4000-8000-0000000010a0'

function compile(alt: string, assetAlt?: string) {
  const input = buildDemoCompileInput()
  const header = { ...input.site.settings.header, logo: { assetId, alt } }
  const asset = { id: assetId, publicPath: '/media/example-brand.svg', width: 96, height: 48, altText: assetAlt ?? '', contentSha256: 'f'.repeat(64) }
  return createStaticSiteRenderer().compileStaticSiteRelease({
    ...input,
    site: { ...input.site, settings: { ...input.site.settings, header } },
    assets: assetAlt === undefined ? new Map() : new Map([[assetId, asset]]),
  }).files
}

// Isolate the link that contains the logo, not the separate "Home" nav item on the same page.
function logoLink(html: string | undefined) {
  const header = html?.match(/<header\b[^>]*>([\s\S]*?)<\/header>/i)?.[1] ?? ''
  const link = [...header.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)].find(([, , inner]) => inner?.includes('<img'))
  if (!link?.[1] || !link[2]) throw new Error('expected a linked image in the compiled header')
  const attrs = link[1]
  const inner = link[2]
  const alt = inner.match(/<img\b[^>]*\salt="([^"]*)"/i)?.[1]
  if (alt === undefined) throw new Error('expected an explicit image alt attribute')
  const label = attrs.match(/\saria-label="([^"]*)"/i)?.[1]?.trim()
  const text = inner.replace(/<[^>]+>/g, '').trim()
  const title = attrs.match(/\stitle="([^"]*)"/i)?.[1]?.trim()
  return { href: attrs.match(/\shref="([^"]*)"/i)?.[1], imageAlt: alt, name: label || [text, alt.trim()].filter(Boolean).join(' ') || title || '' }
}

it.each([
  { language: 'en', path: 'contact/index.html', href: '/', expected: /home/i, alt: '', assetAlt: undefined },
  { language: 'zh-CN', path: 'zh-CN/contact/index.html', href: '/zh-CN', expected: /首页|主页/, alt: '  ', assetAlt: '   ' },
])('decorative logo links to a named $language homepage from a different page', ({ path, href, expected, alt, assetAlt }) => {
  const link = logoLink(compile(alt, assetAlt)[path]?.content)
  expect(link.href).toBe(href)
  expect(link.imageAlt.trim()).toBe('')
  expect(link.name).toMatch(expected)
})

it.each([
  { label: 'explicit logo text', alt: 'Northwind identity', assetAlt: 'Other artwork', name: 'Northwind identity' },
  { label: 'usable asset name', alt: ' ', assetAlt: 'Northwind emblem', name: 'Northwind emblem' },
])('preserves the $label as a usable name on the localized link', ({ alt, assetAlt, name }) => {
  const link = logoLink(compile(alt, assetAlt)['zh-CN/contact/index.html']?.content)
  expect(link.href).toBe('/zh-CN')
  expect(link.imageAlt).toBe(name)
  expect(link.name).toContain(name)
})
