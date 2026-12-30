// @vitest-environment happy-dom
// A block's own color, font and font size in the editor: set in the side panel, shown in the real Puck canvas, kept by
// saving, and handed on to publishing.
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import type { PageData } from '@platform/sitespec'
import { type CustomField, Puck } from '@puckeditor/core'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { GET } from '@/app/api/editor-fonts/[family]/[...file]/route'
import { reviewAiProposal } from '@/editor/ai-edit'
import { blockStyleField } from '@/editor/block-style-field'
import { buildPuckConfig, fieldsForBlock } from '@/editor/puck-config'
import { fromPuckData } from '@/editor/puck-data'
import { normalizePageDataForCompile } from '@/server/merchant-site-compile'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const STYLE = { color: '#0a5c36', font: 'noto-serif', fontSize: 24 }
const block = (type: string, id: string, extra: Record<string, unknown> = {}) => ({
  type,
  props: { ...(structuredClone(FULL_BLOCK_REGISTRY.get(type)?.defaults) as Record<string, unknown>), id, _v: 1, ...extra },
})
const pageOf = (...content: unknown[]) => ({ root: { props: { title: 'Home' } }, content }) as unknown as PageData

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
  it('are on every block', () => {
    for (const def of FULL_BLOCK_REGISTRY.list()) expect(fieldsForBlock(def, 'en')._style?.type, def.type).toBe('custom')
  })

  it('change one thing at a time, and leave nothing behind when all of it is taken back', async () => {
    let value: unknown
    const field = blockStyleField('en') as CustomField<unknown>
    const draw = () =>
      act(async () => {
        root.render(createElement(field.render as never, { field, name: '_style', id: 's', value, onChange: (v: unknown) => (value = v), readOnly: false }))
      })
    const choose = async (label: string, next: string) => {
      await draw()
      const control = [...el.querySelectorAll('label')].find((l) => l.textContent?.startsWith(label))?.querySelector<HTMLInputElement>('input, select')
      if (!control) throw new Error(`no ${label}`)
      const proto = control.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype
      await act(async () => {
        Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(control, next)
        control.dispatchEvent(new Event(control.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }))
      })
    }
    await choose('Text color', '#0a5c36')
    expect(value).toEqual({ color: '#0a5c36' })
    await choose('Font size', '24')
    await choose('Font', 'noto-serif')
    expect(value).toEqual(STYLE)
    await choose('Font size', '')
    await choose('Font', '')
    expect(value).toEqual({ color: '#0a5c36' })
    await draw()
    await act(async () => [...el.querySelectorAll('button')].find((b) => b.textContent === 'Reset color')?.click())
    expect(value).toBeUndefined()
  })
})

describe('the canvas', () => {
  it('shows the style on that block only, inside a container too', async () => {
    const config = buildPuckConfig(FULL_BLOCK_REGISTRY, { locale: 'en', requiredBlockIds: [] })
    const content = [
      block('Hero', 'h-1', { headline: 'Lamps', _style: STYLE }),
      block('Hero', 'h-2', { headline: 'Plain' }),
      block('Section', 's-1', { children: [block('Spacer', 'sp-1', { _style: { fontSize: 32 } })] }),
    ]
    await act(async () => {
      root.render(createElement(Puck, { config, data: { content, root: { props: {} } } as never, iframe: { enabled: false } }))
    })
    await act(() => new Promise((done) => setTimeout(done, 200)))
    const styled = [...el.querySelectorAll<HTMLElement>('[data-block-style]')]
    expect(styled).toHaveLength(2)
    const css = styled[0]?.getAttribute('style') ?? ''
    expect(styled[0]?.textContent).toContain('Lamps')
    expect(css).toMatch(/(?:^|;)\s*color:\s*(?:#0a5c36|rgb\(10, 92, 54\))/)
    expect(css).toContain('Noto Serif')
    expect(css).toMatch(/font-size:\s*24px/)
    expect(styled[0]?.querySelector('link')?.getAttribute('href')).toBe('/api/editor-fonts/noto-serif/site.css')
    expect(styled[1]?.getAttribute('style')).toMatch(/font-size:\s*32px/)
  })

  it('gets the same font files a published site gets', async () => {
    const get = (family: string, ...file: string[]) => GET(new Request('http://localhost/'), { params: Promise.resolve({ family, file }) })
    const css = await (await get('manrope', 'site.css')).text()
    expect(css).toContain("font-family:'Manrope'")
    const file = /url\((fonts\/[\w.-]+)\)/.exec(css)?.[1] ?? ''
    const font = await get('manrope', ...file.split('/'))
    expect(font.headers.get('content-type')).toBe('font/woff2')
    expect(new TextDecoder().decode((await font.arrayBuffer()).slice(0, 4))).toBe('wOF2')
    expect((await get('comic-sans', 'site.css')).status).toBe(404)
    expect((await get('manrope', 'fonts', '..', 'package.json')).status).toBe(404)
  })
})

describe('saving and publishing', () => {
  it('keep it, on a block inside a container too', () => {
    const page = pageOf(block('Hero', 'h-1', { _style: STYLE }), block('Section', 's-1', { children: [block('Spacer', 'sp-1', { _style: { fontSize: 32 } })] }))
    const saved = fromPuckData(page, FULL_BLOCK_REGISTRY)
    if (!saved.ok) throw new Error(saved.issues.join('\n'))
    const [hero, section] = normalizePageDataForCompile(saved.page).content
    expect(hero?.props._style).toEqual(STYLE)
    expect((section?.props.children as { props: { _style: unknown } }[])[0]?.props._style).toEqual({ fontSize: 32 })
  })

  it('refuse one that is not valid', () => {
    expect(fromPuckData(pageOf(block('Spacer', 'sp-1', { _style: { color: 'red;}' } })), FULL_BLOCK_REGISTRY).ok).toBe(false)
  })

  it('is not changed by an AI edit', () => {
    const page = pageOf(block('Hero', 'h-1', { _style: STYLE }))
    const review = (ops: unknown[]) =>
      reviewAiProposal(page, { ops, summary: 'x' } as never, FULL_BLOCK_REGISTRY, { lockedBlockIds: [], requiredBlockIds: [], factBindings: [] } as never)
    expect(review([{ op: 'replace', path: '/content/0/props/headline', value: 'New lamps' }]).ok).toBe(true)
    expect(review([{ op: 'remove', path: '/content/0/props/_style' }]).ok).toBe(false)
  })
})
