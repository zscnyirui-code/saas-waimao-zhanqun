// A block's own text style: any block takes `_style` with color, font and font size, checked on its own and kept apart
// from the block's props, the way `_variant` is.
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { CORE_BLOCKS, coreRegistry, createRegistry, defineBlock, migratePageData, type PageData, validatePageData } from '../src/index.ts'
import { makePage } from './helpers.ts'

const STYLE = { color: '#0A5C36', font: 'noto-serif', fontSize: 22 }
const styled = (type: string, style: unknown) => {
  const def = coreRegistry.get(type)
  return { type, props: { ...structuredClone(def?.defaults), id: 'b-1', _v: def?.version, _style: style } }
}
const errors = (block: unknown) => validatePageData(makePage([block]), coreRegistry).issues.filter((i) => i.level === 'error')

describe('_style on a block', () => {
  it.each(CORE_BLOCKS.map((d) => d.type))('%s takes a color, a font and a font size', (type) => {
    expect(errors(styled(type, STYLE)).filter((i) => i.pointer.includes('_style') || i.message.includes('_style'))).toEqual([])
    expect(validatePageData(makePage([styled(type, STYLE)]), coreRegistry).data?.content[0]?.props._style).toEqual(STYLE)
  })

  it('takes any one of them alone, and works inside a container', () => {
    for (const style of [{ color: '#ffffff' }, { font: 'inter' }, { fontSize: 14 }, {}]) expect(errors(styled('Spacer', style))).toEqual([])
    const section = { type: 'Section', props: { ...structuredClone(coreRegistry.get('Section')?.defaults), id: 's-1', children: [styled('Spacer', STYLE)] } }
    expect(errors(section)).toEqual([])
  })

  it.each([
    ['a color that is not #rrggbb', { color: 'red' }],
    ['CSS smuggled into the color', { color: '#000000;background:url(//x)' }],
    ['a font the site cannot serve', { font: 'comic-sans' }],
    ['a size too small to read', { fontSize: 11 }],
    ['a size over the limit', { fontSize: 73 }],
    ['anything else', { background: '#ffffff' }],
  ])('refuses %s', (_what, style) => {
    const found = errors(styled('Spacer', style))
    expect(found.length).toBeGreaterThan(0)
    expect(found.every((i) => i.pointer.includes('/props/_style'))).toBe(true)
  })

  it('is a reserved name, and an upgrade of the block neither sees it nor loses it', () => {
    const def = {
      type: 'Tile',
      version: 2,
      group: 'content' as const,
      label: { 'zh-CN': '磁贴', en: 'Tile' },
      props: z.strictObject({ heading: z.string() }),
      defaults: { heading: 'A' },
      migrations: { 1: (props: Record<string, unknown>) => ({ heading: Object.keys(props).sort().join() }) },
    }
    expect(() => defineBlock({ ...def, props: z.strictObject({ heading: z.string(), _style: z.string().optional() }) })).toThrow('_style')
    const old = makePage([{ type: 'Tile', props: { id: 't-1', _v: 1, title: 'A', _style: STYLE } }]) as unknown as PageData
    const { data } = migratePageData(old, createRegistry([defineBlock(def)]))
    expect(data.content[0]?.props).toEqual({ id: 't-1', _v: 2, heading: 'title', _style: STYLE })
  })
})
