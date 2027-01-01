// The four rules that keep the demos apart catch a copy: recoloured, reordered, or with a section more. Needs no demo.
import type { Theme } from '@platform/sitespec'
import { describe, expect, it } from 'vitest'
import { ALL_BUILTIN_THEMES } from '../src/builtin-themes.ts'
import { FULL_BLOCK_REGISTRY } from '../src/extended-blocks.ts'
import { buildBlocks, colourDistance, type DemoBlock, drawnLook, firstScreen, type Home, RULES, type Rule, sectionLooks, tooAlike } from './w2-demos-rules.ts'

const [studio, , industrial] = ALL_BUILTIN_THEMES as readonly [Theme, Theme, Theme]
const HOME: readonly DemoBlock[] = [
  { type: 'Announcement', look: 'bar' },
  { type: 'Hero', look: 'split' },
  { type: 'CategoryGrid', look: 'tiles' },
  { type: 'ProductGrid', look: 'image-top' },
  { type: 'FactoryStats' },
  { type: 'OemProcess', look: 'cards' },
  { type: 'Faq' },
  { type: 'InquiryForm' },
]
const OTHER: readonly DemoBlock[] = [
  { type: 'PageHeader', look: 'image' },
  { type: 'Showcase', look: 'tabs' },
  { type: 'ProductGrid', look: 'overlay' },
  { type: 'CaseStudies', look: 'featured' },
  { type: 'Pricing', look: 'table' },
  { type: 'ContactForm' },
]
const home = (id: string, blocks: readonly DemoBlock[], theme: Theme = studio): Home => ({ id, theme, content: buildBlocks(blocks, 'en', id) })
const painted = (color: Partial<Theme['tokens']['color']>, theme: Theme = studio): Theme => ({
  ...theme,
  tokens: { ...theme.tokens, color: { ...theme.tokens.color, ...color } },
})
const caughtBy = (a: Home, b: Home) => (Object.keys(RULES) as Rule[]).filter((rule) => tooAlike([a, b], rule).length > 0)

describe('the rules that keep demos apart', () => {
  it('let two pages through that have nothing in common', () => {
    expect(caughtBy(home('a', HOME), home('b', OTHER, industrial))).toEqual([])
  })

  it('catch a recoloured copy by everything but its colours', () => {
    expect(caughtBy(home('a', HOME), home('b', HOME, { ...studio, tokens: industrial.tokens }))).toEqual(['order', 'firstScreen', 'sections'])
  })

  it('catch a reordered copy by its colours and its sections', () => {
    const reordered = [...HOME].reverse()
    expect(caughtBy(home('a', HOME), home('b', reordered))).toEqual(['colours', 'sections'])
    expect(caughtBy(home('a', HOME), home('b', reordered, industrial))).toEqual(['sections'])
  })

  it('catch a copy with a section added, left out or swapped as the same order', () => {
    for (const changed of [[...HOME, { type: 'Subscribe' }], HOME.slice(1), HOME.map((b, n) => (n === 5 ? { type: 'Video' } : b))]) {
      expect(caughtBy(home('a', HOME), home('b', changed, industrial))).toContain('order')
    }
  })

  it('are not fooled by headings and lines put in between', () => {
    const padded = HOME.flatMap((block) => [block, { type: 'Divider' }, { type: 'Heading' }, { type: 'Spacer' }])
    expect(caughtBy(home('a', HOME), home('b', padded, industrial))).toEqual(expect.arrayContaining(['order', 'sections']))
  })

  it('see through a look that is only written differently: the theme’s own or the first one is what is drawn', () => {
    const silent = HOME.map(({ look: _look, ...block }) => block)
    const [said, unsaid] = [home('a', [{ type: 'Hero', look: 'full-bleed' }]), home('b', [{ type: 'Hero' }])]
    expect(studio.blockVariants.Hero).toBe('full-bleed')
    expect([...sectionLooks(unsaid)]).toEqual([...sectionLooks(said)])
    expect(drawnLook(home('c', silent).content[2] as Home['content'][number], studio)).toBe('tiles')
  })

  it('count what stands inside a grid', () => {
    const grid = home('a', [{ type: 'Grid', children: { items: [{ type: 'Hero', look: 'boxed' }, { type: 'Faq' }] } }])
    expect([...sectionLooks(grid)]).toEqual(['Grid:', 'Hero:boxed', 'Faq:'])
  })

  it.each([
    ['a shade darker', { primary: '#0a4a82', accent: '#83370a' }],
    ['buttons alone', { primary: '#7a1fa2' }],
    ['accent alone', { accent: '#0f766e' }],
    ['paper alone', { background: '#1c1917', surface: '#292524' }],
    ['the same paper under other buttons', { primary: '#9d174d', accent: '#0f766e' }],
  ])('tell %s from a colour set of its own', (_name, color) => {
    expect(tooAlike([home('a', HOME), home('b', OTHER, painted(color))], 'colours')).toHaveLength(1)
  })

  it('want two parts of the first screen to differ, not one', () => {
    const [announcement, , ...rest] = HOME as [DemoBlock, DemoBlock, ...DemoBlock[]]
    const one = home('b', [announcement, { type: 'Hero', look: 'boxed' }, ...rest], industrial.layout.header === studio.layout.header ? industrial : studio)
    expect(tooAlike([home('a', HOME), one], 'firstScreen')).toHaveLength(1)
    const two = home('c', [{ type: 'Hero', look: 'boxed' }, ...rest])
    expect(tooAlike([home('a', HOME), two], 'firstScreen')).toEqual([])
    const centred = home('d', [announcement, { type: 'Hero', look: 'boxed', props: { align: 'center' } }, ...rest])
    expect(tooAlike([home('a', HOME), centred], 'firstScreen')).toEqual([])
    expect(firstScreen(centred)[3]).toContain('center')
  })

  it('allow exactly half of the sections in the same look, and not one more', () => {
    const own = ['Subscribe', 'Consult', 'Pricing', 'CaseStudies'].map((type) => ({ type }))
    expect(tooAlike([home('a', HOME), home('b', [...HOME.slice(0, 4), ...own])], 'sections')).toEqual([])
    expect(tooAlike([home('a', HOME), home('b', [...HOME.slice(0, 5), ...own.slice(1)])], 'sections')).toHaveLength(1)
  })

  it('measure colour as the eye does', () => {
    expect(colourDistance('#000000', '#ffffff')).toBeCloseTo(1, 2)
    expect(colourDistance('#0b4f8a', '#0b4f8a')).toBe(0)
    expect(colourDistance('#ffffff', '#fafafa')).toBeLessThan(0.02)
  })

  it('build a page from any block of the library, with ids of its own inside containers', () => {
    const all = buildBlocks(
      FULL_BLOCK_REGISTRY.types().map((type) => ({ type })),
      'zh-TW',
      'all',
    )
    expect(all).toHaveLength(67)
    expect(all.every((block) => typeof block.props.id === 'string')).toBe(true)
  })
})
