// A line break typed inside a paragraph (Shift+Enter in the editor) is on the page and on the canvas, not turned into a space.
import type { ComponentData } from '@platform/sitespec'
import { describe, expect, it } from 'vitest'
import { type BlockRenderContext, renderBlock } from '../src/block-html.ts'
import { buildDemoCompileInput } from '../src/demo-site.ts'

const { site, theme } = buildDemoCompileInput()
const context = {
  settings: site.settings,
  theme,
  locale: 'en',
  pagesById: new Map(),
  assets: new Map(),
  publicProductsById: new Map(),
} as unknown as BlockRenderContext
const draw = (blocks: unknown[]) => renderBlock({ type: 'RichText', props: { id: 't', width: 'narrow', content: { blocks } } } as ComponentData, context)

describe('line breaks in a formatted text', () => {
  it('are kept in paragraphs, list items and quotes', () => {
    const html = draw([
      { type: 'p', children: [{ text: 'one\ntwo', bold: true }] },
      { type: 'ul', items: [[{ text: 'three\r\nfour' }]] },
      { type: 'quote', children: [{ text: 'five\nsix' }] },
    ])
    expect(html).toContain('<p><strong>one<br>two</strong></p>')
    expect(html).toContain('<li>three<br>four</li>')
    expect(html).toContain('<blockquote>five<br>six</blockquote>')
  })

  it('do not let markup through with them', () => {
    expect(draw([{ type: 'p', children: [{ text: 'a <br>\n<i>b' }] }])).toContain('<p>a &lt;br&gt;<br>&lt;i&gt;b</p>')
  })
})
