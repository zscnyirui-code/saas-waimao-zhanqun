// @vitest-environment happy-dom
// What a section offers to choose: looks that really differ, columns that really count, and steps of space that match what
// the storefront's stylesheet gives each section.
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import { buildCanvasCss } from '@platform/renderer/storefront-css'
import { describe, expect, it } from 'vitest'
import { defaultBaseTheme } from '@/editor/block-preview'
import { sampleProps } from '@/editor/section-catalog'
import { columnsOf, looksOf, ownSpace, spacesOf } from '@/editor/section-choices'
import { thumbnailBlock, thumbnailHtml } from '@/editor/section-thumbnail'

const CSS = buildCanvasCss(defaultBaseTheme(), undefined, '.ec-page')
const props = (type: string, extra: Record<string, unknown> = {}) => {
  const def = FULL_BLOCK_REGISTRY.get(type)
  if (!def) throw new Error(type)
  return { ...sampleProps(def, 'en'), id: 'x', ...extra }
}

describe('looks', () => {
  it('leaves out looks that draw the same section', () => {
    // they come back by themselves once the stylesheet has rules for them
    for (const [type, look] of [
      ['ArticleList', 'article-list-featured'],
      ['TeamGrid', 'team-grid-leader-quote'],
    ] as const) {
      expect(looksOf(type, props(type), 'en') === null, type).toBe(!CSS.includes(`.${look}`))
    }
    expect(looksOf('Hero', props('Hero'), 'en')?.options).toHaveLength(3)
    expect(looksOf('ProductGrid', props('ProductGrid'), 'en')?.options).toHaveLength(3)
  })

  it('offers a setting that decides the style when a section has no looks of its own', () => {
    const looks = looksOf('Section', props('Section', { background: 'surface' }), 'en')
    expect(looks?.current).toBe('surface')
    expect(looks?.options.find((o) => o.id === 'primary')?.apply({ id: 'x', padding: 'none' })).toEqual({ id: 'x', padding: 'none', background: 'primary' })
    expect(looksOf('Faq', props('Faq'), 'en')).toBeNull()
  })

  it('puts looks that leave out some of the words last, and says so', () => {
    const words = { checkpoints: [{ title: 'Port of loading', detail: 'We ship from Ningbo' }] }
    const looks = looksOf('GlobalTrade', props('GlobalTrade', words), 'en')
    const flags = looks?.options.map((o) => o.hidesText) ?? []
    expect(flags[0]).toBe(false)
    expect(flags.at(-1)).toBe(true)
    expect(flags).toEqual([...flags].sort((a, b) => Number(a) - Number(b)))
    // the flag is right for every look: it stands on those that do not draw the merchant's words, and on no other
    for (const look of looks?.options ?? []) {
      const html = thumbnailHtml([{ type: 'GlobalTrade', props: look.content }], 'en')
      expect(look.hidesText, look.id).toBe(!(html.includes('Port of loading') && html.includes('We ship from Ningbo')))
    }
    // the order does not change with the look in use, or the pictures would jump under the pointer
    const other = looksOf('GlobalTrade', props('GlobalTrade', { ...words, _variant: looks?.options.at(-1)?.id }), 'en')
    expect(other?.options.map((o) => o.id)).toEqual(looks?.options.map((o) => o.id))
  })

  it('says nothing of the words a section was added with, in any language, until the merchant writes their own', () => {
    for (const def of FULL_BLOCK_REGISTRY.list()) {
      for (const locale of ['en', 'zh-CN', 'zh-TW'] as const) {
        const added = { ...sampleProps(def, locale), id: 'x' }
        expect(
          looksOf(def.type, added, 'en')
            ?.options.filter((o) => o.hidesText)
            .map((o) => o.id) ?? [],
          `${def.type} ${locale}`,
        ).toEqual([])
      }
    }
    // a word of the sample that the merchant puts somewhere else is theirs
    const hidden = (extra: Record<string, unknown>) => looksOf('GlobalTrade', props('GlobalTrade', extra), 'en')?.options.filter((o) => o.hidesText).length
    expect(hidden({ regions: ['Destination'] })).toBeGreaterThan(0)
    expect(hidden({ checkpoints: [{ title: 'Destination', detail: 'Ningbo only' }] })).toBeGreaterThan(0)
  })
})

describe('columns', () => {
  it('are offered only where they change the section', () => {
    expect(columnsOf('ProductGrid', props('ProductGrid', { _variant: 'image-top' }))?.options.map((o) => o.id)).toEqual(['2', '3', '4'])
    expect(columnsOf('ProductGrid', props('ProductGrid', { _variant: 'side-by-side' }))).toBeNull()
    // stores a number of columns that its markup does not use
    const cols = (columns: number) =>
      thumbnailHtml(
        [thumbnailBlock('ArticleList', 'en', { content: props('ArticleList', { columns }) })].filter((b) => b !== null),
        'en',
      )
    expect(columnsOf('ArticleList', props('ArticleList')) === null).toBe(cols(2) === cols(3))
    // here `columns` is the headings of a table
    expect(columnsOf('ComparisonTable', props('ComparisonTable'))).toBeNull()
    expect(columnsOf('Columns', props('Columns', { ratio: '35:65' }))?.current).toBeNull()
  })
})

describe('space', () => {
  const weight = (selector: string) => (selector.match(/[.#[:](?!:)/g)?.length ?? 0) * 10 + (selector.match(/(?:^|[\s>+~])[a-z]/g)?.length ?? 0)
  const rules = [...CSS.replace(/@media[^{]+\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)].flatMap(([, selectors, body]) => {
    const pad = /(?:^|[;\s])padding(?:-block)?:\s*([^;]+)/.exec(body as string)?.[1]
    return pad ? (selectors as string).split(/,(?![^(]*\))/).map((selector) => ({ selector: selector.trim(), pad: pad.trim() })) : []
  })
  /** What the stylesheet keeps free above and below the section's root element */
  const cssSpace = (type: string, extra: Record<string, unknown>, inside: boolean) => {
    const drawn = thumbnailBlock(type, 'en', { content: props(type, extra) })
    document.body.innerHTML = `<div class="ec-page"><div class="site-main">${inside ? '<section class="block-section"><div class="container">' : ''}${drawn ? thumbnailHtml([drawn], 'en') : ''}</div></div>`
    const main = document.querySelector('.site-main')
    const element = (inside ? main?.querySelector('.container') : main)?.firstElementChild
    const hit = rules.filter(({ selector }) => element?.matches(selector)).sort((a, b) => weight(a.selector) - weight(b.selector))
    return hit.at(-1)?.pad ?? '0'
  }
  const step = (pad: string) => {
    if (pad === '0') return 'none'
    if (pad.startsWith('calc(var(--section-pad) * 1.')) return 'large'
    if (pad === 'var(--section-pad)') return 'medium'
    return Number.parseFloat(pad) <= 1.5 ? 'small' : pad
  }

  it.each([false, true])('shows the step a section really has when nothing was chosen (inside another: %s)', (inside) => {
    const wrong: string[] = []
    for (const def of FULL_BLOCK_REGISTRY.list()) {
      for (const look of def.variants ?? [undefined]) {
        const extra = look ? { _variant: look } : {}
        const group = spacesOf(def.type, props(def.type, extra), inside)[0]
        // sections with a setting of their own for it
        if (!group || def.type === 'Spacer' || def.type === 'Section') continue
        const real = step(cssSpace(def.type, extra, inside))
        if (group.current !== real || ownSpace(def.type, extra, inside) !== real) wrong.push(`${def.type} ${look ?? ''}: says ${group.current}, has ${real}`)
      }
    }
    expect(wrong).toEqual([])
  })

  it('is there for every section except those that float over the page', () => {
    const none = FULL_BLOCK_REGISTRY.types().filter((type) => spacesOf(type, props(type), false).length === 0)
    expect(none.sort()).toEqual(['ChatLauncher', 'CookieNotice', 'InquiryBar', 'WhatsAppButton'])
  })
})
