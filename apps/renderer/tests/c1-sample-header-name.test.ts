// C1 header: the brand link of the sample and demo sites carries the company name, so "Home" appears once.
import { expect, it } from 'vitest'
import { buildDemoCompileInput } from '../src/demo-site.ts'
import { createStaticSiteRenderer } from '../src/index.ts'

// The public sample (infra/deploy/storefront-sample.mjs) keeps the demo site's header settings
const files = createStaticSiteRenderer().compileStaticSiteRelease(buildDemoCompileInput()).files

it.each([
  { path: 'index.html', name: 'Northlight Lighting', home: 'Home' },
  { path: 'zh-CN/index.html', name: '诺光照明', home: '首页' },
  { path: 'contact/index.html', name: 'Northlight Lighting', home: 'Home' },
])('$path names the company on the brand link and says $home once', ({ path, name, home }) => {
  const header = /<header[\s\S]*?<\/header>/.exec(files[path]?.content ?? '')?.[0] ?? ''
  const links = [...header.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/g)].map(([, attrs, inner]) => ({
    brand: attrs?.includes('brand-link'),
    text: inner?.replace(/<[^>]*>/g, ''),
  }))
  expect(links.find((l) => l.brand)?.text).toBe(name)
  expect(links.filter((l) => l.text === home)).toHaveLength(1)
})
