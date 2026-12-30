// @vitest-environment happy-dom
// Hiding or moving a block on phones, tablets or desktops in the editor: set in the side panel, told in the real Puck
// canvas, kept by saving, handed on to publishing, and refused for a block the page needs.
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import type { PageData } from '@platform/sitespec'
import { type CustomField, Puck } from '@puckeditor/core'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { reviewAiProposal } from '@/editor/ai-edit'
import { blockDevicesField } from '@/editor/block-devices-field'
import { buildPuckConfig, fieldsForBlock } from '@/editor/puck-config'
import { assertRequiredBlocksKept, fromPuckData } from '@/editor/puck-data'
import { normalizePageDataForCompile } from '@/server/merchant-site-compile'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const block = (type: string, id: string, extra: Record<string, unknown> = {}) => ({
  type,
  props: { ...(structuredClone(FULL_BLOCK_REGISTRY.get(type)?.defaults) as Record<string, unknown>), id, _v: 1, ...extra },
})
const pageOf = (...content: unknown[]) => ({ root: { props: { title: 'Home' } }, content }) as unknown as PageData
const DEVICES = { phone: { hide: true }, tablet: { move: -2 } }

let el: HTMLDivElement
let root: Root
beforeEach(() => {
  el = document.createElement('div')
  document.body.append(el)
  root = createRoot(el)
})
afterEach(async () => {
  // Puck starts a 500 ms timer on mount and never clears it: let it fire while the page still exists
  await act(() => new Promise((done) => setTimeout(done, 600)))
  await act(() => root.unmount())
  el.remove()
})

describe('the settings', () => {
  let value: unknown
  const draw = (required = false) => {
    const field = blockDevicesField('en', required) as CustomField<unknown>
    return act(async () => {
      root.render(createElement(field.render as never, { field, name: '_devices', id: 'd', value, onChange: (v: unknown) => (value = v), readOnly: false }))
    })
  }
  const press = async (device: string, what: string) => {
    await draw()
    const row = el.querySelector(`[data-device="${device}"]`)
    const target = what === 'show' ? row?.querySelector('input') : [...(row?.querySelectorAll('button') ?? [])].find((b) => b.textContent === what)
    await act(async () => target?.click())
  }

  it('are on every block', () => {
    for (const def of FULL_BLOCK_REGISTRY.list()) expect(fieldsForBlock(def, 'en')._devices?.type, def.type).toBe('custom')
  })

  it('change one device at a time, and leave nothing behind when all of it is taken back', async () => {
    value = undefined
    await press('phone', 'show')
    await press('tablet', 'Earlier')
    await press('tablet', 'Earlier')
    expect(value).toEqual(DEVICES)
    await draw()
    expect(el.textContent).toContain('2 places earlier')
    await press('tablet', 'Later')
    await press('tablet', 'Later')
    expect(value).toEqual({ phone: { hide: true } })
    await press('phone', 'show')
    expect(value).toBeUndefined()
  })

  it('do not offer to hide a required block', async () => {
    value = undefined
    await draw(true)
    expect([...el.querySelectorAll('input')].map((i) => i.disabled)).toEqual([true, true, true])
    expect(el.textContent).toContain('This block is required')
  })
})

it('the canvas keeps a hidden block in reach and says where it differs', async () => {
  const config = buildPuckConfig(FULL_BLOCK_REGISTRY, { locale: 'en', requiredBlockIds: [] })
  const content = [block('Hero', 'h-1', { headline: 'Lamps', _devices: DEVICES }), block('Hero', 'h-2', { headline: 'Plain' })]
  await act(async () => {
    root.render(createElement(Puck, { config, data: { content, root: { props: {} } } as never, iframe: { enabled: false } }))
  })
  await act(() => new Promise((done) => setTimeout(done, 200)))
  const notes = [...el.querySelectorAll('[data-device-note]')]
  expect(notes.map((n) => n.textContent)).toEqual(['Hidden on phones · Tablets: 2 places earlier'])
  expect(notes[0]?.parentElement?.getAttribute('data-fade-on')).toBe('phone')
  expect(notes[0]?.parentElement?.textContent).toContain('Lamps')
})

describe('saving and publishing', () => {
  it('keep it, on a block inside a container too', () => {
    const page = pageOf(block('Hero', 'h-1', { _devices: DEVICES }), block('Section', 's-1', { children: [block('Spacer', 'sp-1', { _devices: DEVICES })] }))
    const saved = fromPuckData(page, FULL_BLOCK_REGISTRY)
    if (!saved.ok) throw new Error(saved.issues.join('\n'))
    const [hero, section] = normalizePageDataForCompile(saved.page).content
    expect(hero?.props._devices).toEqual(DEVICES)
    expect((section?.props.children as { props: { _devices: unknown } }[])[0]?.props._devices).toEqual(DEVICES)
  })

  it('refuse one that is not valid', () => {
    expect(fromPuckData(pageOf(block('Spacer', 'sp-1', { _devices: { phone: { move: 99 } } })), FULL_BLOCK_REGISTRY).ok).toBe(false)
  })

  it('refuse to hide a required block on one device, and let it move', () => {
    const before = pageOf(block('InquiryForm', 'f-1'))
    const change = (devices: unknown) => () => assertRequiredBlocksKept(before, pageOf(block('InquiryForm', 'f-1', { _devices: devices })), ['f-1'])
    expect(change({ phone: { hide: true } })).toThrow('cannot be hidden')
    expect(change({ phone: { move: -1 } })).not.toThrow()
  })

  it('is not changed by an AI edit', () => {
    const ops = [{ op: 'remove', path: '/content/0/props/_devices' }]
    const opts = { lockedBlockIds: [], requiredBlockIds: [], factBindings: [] }
    expect(reviewAiProposal(pageOf(block('Hero', 'h-1', { _devices: DEVICES })), { ops, summary: 'x' } as never, FULL_BLOCK_REGISTRY, opts as never).ok).toBe(
      false,
    )
  })
})
