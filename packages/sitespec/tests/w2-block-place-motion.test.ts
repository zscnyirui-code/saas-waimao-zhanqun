// Two settings any block can carry: `_place` (columns and rows inside a Grid) and `_motion` (one of the motions, or none).
// Checked on their own, kept apart from the block's props, and absent from a page that does not use them.
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import * as sitespec from '../src/index.ts'
import { componentSchema, coreRegistry, createRegistry, defineBlock, migratePageData, type PageData, validatePageData } from '../src/index.ts'
import { makePage } from './helpers.ts'

// Read by name, so one missing export fails its own tests and not the whole file
const api = sitespec as unknown as {
  MAX_PLACE: unknown
  BLOCK_MOTIONS: readonly string[]
  blockPlaceSchema: z.ZodType
  blockMotionSchema: z.ZodType
}
const MOTIONS = ['none', 'fade-up', 'stagger', 'count-up', 'marquee', 'parallax', 'reveal-mask', 'page-transition', 'hover-lift']
const PLACE = { cols: 2, rows: 3 }
const BOTH = { _place: PLACE, _motion: 'fade-up' }

const block = (type: string, id: string, extra: Record<string, unknown> = {}) => ({
  type,
  props: { id, _v: coreRegistry.get(type)?.version, ...structuredClone(coreRegistry.get(type)?.defaults), ...extra },
})
const errors = (...content: unknown[]) => validatePageData(makePage(content), coreRegistry).issues.filter((i) => i.level === 'error')

const BAD: [string, string, unknown][] = [
  ['no column', '_place', { cols: 0 }],
  ['a fifth column', '_place', { cols: 5 }],
  ['a fourth row', '_place', { rows: 4 }],
  ['no row', '_place', { rows: 0 }],
  ['half a column', '_place', { cols: 1.5 }],
  ['a column written as text', '_place', { cols: '2' }],
  ['a place setting it does not know', '_place', { cols: 2, left: 1 }],
  ['a place that is not an object', '_place', 'wide'],
  ['an empty place value', '_place', null],
  ['a motion it does not know', '_motion', 'spin'],
  ['a motion in other letters', '_motion', 'Fade-Up'],
  ['an empty motion', '_motion', ''],
  ['a list of motions', '_motion', ['fade-up']],
  ['an empty motion value', '_motion', null],
]

describe('the two settings', () => {
  it('have the limits and the names of the contract', () => {
    expect(api.MAX_PLACE).toEqual({ cols: 4, rows: 3 })
    expect(api.BLOCK_MOTIONS).toEqual(MOTIONS)
    for (const motion of MOTIONS) expect(api.blockMotionSchema.parse(motion)).toBe(motion)
    for (const place of [{}, { cols: 1 }, { rows: 1 }, { cols: 4, rows: 3 }]) expect(api.blockPlaceSchema.parse(place)).toEqual(place)
  })

  it.each(BAD)('refuse %s in their own schema', (_what, key, value) => {
    const schema = key === '_place' ? api.blockPlaceSchema : api.blockMotionSchema
    expect(schema.safeParse(value).success).toBe(false)
  })

  it.each(['_place', '_motion'])('%s is a reserved name in a block definition', (name) => {
    const props = z.strictObject({ heading: z.string(), [name]: z.string().optional() })
    const def = { type: 'Tile', version: 1, group: 'content' as const, label: { 'zh-CN': '磁贴', en: 'Tile' }, props, defaults: { heading: 'A' } }
    expect(() => defineBlock(def as never)).toThrow(`props must not declare ${name}`)
  })
})

describe('on a page', () => {
  it('are kept on every kind of block, and never reach its own props', () => {
    for (const def of coreRegistry.list()) {
      const plain = block(def.type, 'b-1')
      const found = errors({ ...plain, props: { ...plain.props, ...BOTH } })
      expect(found, def.type).toEqual(errors(plain))
    }
    expect(validatePageData(makePage([block('Spacer', 'b-1', BOTH)]), coreRegistry).data?.content[0]?.props).toMatchObject(BOTH)
  })

  it('are kept inside a container', () => {
    const page = makePage([block('Section', 's-1', { children: [block('Spacer', 'b-1', BOTH)] })])
    const checked = validatePageData(page, coreRegistry)
    expect(checked.issues.filter((i) => i.level === 'error')).toEqual([])
    expect((checked.data?.content[0]?.props.children as { props: unknown }[])[0]?.props).toMatchObject(BOTH)
  })

  it.each(BAD)('refuse %s, at the block that has it', (_what, key, value) => {
    const bad = block('Spacer', 'b-2', { [key]: value })
    const top = errors(block('Spacer', 'b-1'), bad)
    expect(top.length).toBeGreaterThan(0)
    expect(top.every((i) => i.pointer.startsWith(`/content/1/props/${key}`))).toBe(true)
    const inside = errors(block('Section', 's-1', { children: [block('Spacer', 'b-1'), bad] }))
    expect(inside.length).toBeGreaterThan(0)
    expect(inside.every((i) => i.pointer.startsWith(`/content/0/props/children/1/props/${key}`))).toBe(true)
  })

  it('add nothing to a block that does not use them', () => {
    const plain = block('Spacer', 'b-1')
    expect(JSON.stringify(componentSchema.parse(plain))).toBe(JSON.stringify(plain))
    const page = makePage([plain]) as unknown as PageData
    expect(migratePageData(page, coreRegistry).data).toEqual(page)
    expect(JSON.stringify(migratePageData(page, coreRegistry).data)).not.toMatch(/_place|_motion/)
    expect(JSON.stringify(validatePageData(page, coreRegistry).data)).toBe(JSON.stringify(page))
  })
})

describe('an upgrade of the block', () => {
  const tile = defineBlock({
    type: 'Tile',
    version: 2,
    group: 'content',
    label: { 'zh-CN': '磁贴', en: 'Tile' },
    props: z.strictObject({ heading: z.string() }),
    defaults: { heading: 'A' },
    migrations: { 1: (props: Record<string, unknown>) => ({ heading: Object.keys(props).sort().join() }) },
  })
  const box = defineBlock({
    type: 'Box',
    version: 1,
    group: 'layout',
    label: { 'zh-CN': '盒子', en: 'Box' },
    props: z.strictObject({ items: z.array(z.unknown()) }),
    defaults: { items: [] },
    slots: ['items'],
  })
  const old = { type: 'Tile', props: { id: 't-1', _v: 1, title: 'A', ...BOTH } }
  const upgraded = { id: 't-1', _v: 2, heading: 'title', ...BOTH }
  const migrate = (...content: unknown[]) => migratePageData(makePage(content) as unknown as PageData, createRegistry([tile, box])).data

  it('neither sees them nor loses them, inside a container too', () => {
    expect(migrate(old).content[0]?.props).toEqual(upgraded)
    const outer = migrate({ type: 'Box', props: { id: 'x-1', _v: 1, items: [old], ...BOTH } }).content[0]?.props
    expect(outer).toEqual({ id: 'x-1', _v: 1, items: [{ type: 'Tile', props: upgraded }], ...BOTH })
  })

  it('run twice changes nothing more', () => {
    const once = migrate(old)
    expect(migrate(...once.content)).toEqual(once)
  })
})
