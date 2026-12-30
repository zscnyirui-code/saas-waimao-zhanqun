// Hide and move per device: any block takes `_devices`, checked on its own and kept apart from the block's props.
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { coreRegistry, createRegistry, defineBlock, migratePageData, type PageData, validatePageData } from '../src/index.ts'
import { makePage } from './helpers.ts'

const DEVICES = { phone: { hide: true }, tablet: { move: -1 }, desktop: { move: 2 } }
const spacer = (devices: unknown) => ({
  type: 'Spacer',
  props: { ...structuredClone(coreRegistry.get('Spacer')?.defaults), id: 'b-1', _v: 1, _devices: devices },
})
const errors = (block: unknown) => validatePageData(makePage([block]), coreRegistry).issues.filter((i) => i.level === 'error')

describe('_devices on a block', () => {
  it('is kept, whole or in part, inside a container too', () => {
    expect(validatePageData(makePage([spacer(DEVICES)]), coreRegistry).data?.content[0]?.props._devices).toEqual(DEVICES)
    for (const some of [{}, { phone: {} }, { tablet: { hide: false } }]) expect(errors(spacer(some))).toEqual([])
    const section = { type: 'Section', props: { ...structuredClone(coreRegistry.get('Section')?.defaults), id: 's-1', children: [spacer(DEVICES)] } }
    expect(errors(section)).toEqual([])
  })

  it.each([
    ['a device it does not know', { watch: { hide: true } }],
    ['a setting it does not know', { phone: { color: '#000000' } }],
    ['half a place', { phone: { move: 0.5 } }],
    ['a move past the limit', { phone: { move: 21 } }],
  ])('refuses %s', (_what, devices) => {
    const found = errors(spacer(devices))
    expect(found.length).toBeGreaterThan(0)
    expect(found.every((i) => i.pointer.includes('/props/_devices'))).toBe(true)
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
    expect(() => defineBlock({ ...def, props: z.strictObject({ heading: z.string(), _devices: z.string().optional() }) })).toThrow('_devices')
    const old = makePage([{ type: 'Tile', props: { id: 't-1', _v: 1, title: 'A', _devices: DEVICES } }]) as unknown as PageData
    expect(migratePageData(old, createRegistry([defineBlock(def)])).data.content[0]?.props).toEqual({ id: 't-1', _v: 2, heading: 'title', _devices: DEVICES })
  })
})
