// A section looks on the editor canvas as it does for buyers. Every section is put on one page and compiled: whatever a
// stylesheet beside the site's own says about a section, the canvas stylesheet says too.
import { expect, it } from 'vitest'
import { getBuyerChatWidgetAssets } from '../src/buyer-chat-widget.ts'
import { buildDemoCompileInput } from '../src/demo-site.ts'
import { ALL_BLOCKS } from '../src/extended-blocks.ts'
import { createStaticSiteRenderer } from '../src/index.ts'
import { buildEditorCss } from '../src/storefront-css.ts'

const demo = buildDemoCompileInput()

it('draws every section on the canvas with the styles it has on the site', () => {
  const added = ALL_BLOCKS.map((def) => ({ type: def.type, props: { ...def.defaults, id: `every-${def.type.toLowerCase()}`, _v: def.version } }))
  const pages = demo.site.pages.map((page) => {
    if (page.type !== 'HOME') return page
    const document = page.document as { locales: Record<string, { content: unknown[] }> }
    const locales = Object.entries(document.locales).map(([locale, data]) => [locale, { ...data, content: [...data.content, ...added] }])
    return { ...page, document: { ...document, locales: Object.fromEntries(locales) } }
  })
  const { files } = createStaticSiteRenderer().compileStaticSiteRelease({ ...demo, site: { ...demo.site, pages } } as typeof demo)
  const html = String(files['index.html']?.content)
  const linked = [...html.matchAll(/<link rel="stylesheet" href="\/([^"]+)">/g)].map((link) => String(link[1]))
  const beside = linked.filter((path) => !path.startsWith('assets/site.'))
  expect(beside).toEqual([getBuyerChatWidgetAssets().cssPath])

  const canvas = buildEditorCss(demo.theme, undefined, '.page').split('\n')
  const ofSections = beside.flatMap((path) => String(files[path]?.content).split('\n')).filter((rule) => rule.includes('.block-'))
  expect(ofSections).toHaveLength(3)
  for (const rule of ofSections) expect(canvas).toContain(rule)
})

it('changes nothing in what buyers load for the chat', () => {
  // the name carries the hash of the content
  expect(getBuyerChatWidgetAssets().cssPath).toBe('assets/buyer-chat-widget.a8ee82df7340.css')
})
