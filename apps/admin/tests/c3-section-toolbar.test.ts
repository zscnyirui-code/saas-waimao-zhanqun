// @vitest-environment happy-dom
// The bar on a selected section: move, copy, delete, looks, columns and space, each with one press. Real Puck, real
// sections; the window around it is replaced by its context.
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import { type Data, Puck, type PuckAction } from '@puckeditor/core'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEditorOverrides } from '@/editor/editor-overrides'
import { EditorWindowProvider, type EditorWindowState } from '@/editor/editor-window-context'
import { buildPuckConfig } from '@/editor/puck-config'
import { fromPuckData } from '@/editor/puck-data'
import { sampleProps } from '@/editor/section-catalog'
import { SectionToolbar } from '@/editor/section-toolbar'

type Block = { type: string; props: Record<string, unknown> }
const block = (type: string, id: string, extra: Record<string, unknown> = {}): Block => ({
  type,
  props: { ...(structuredClone(FULL_BLOCK_REGISTRY.get(type)?.defaults) as Record<string, unknown>), id, _v: 1, ...extra },
})

let host: HTMLDivElement
let root: Root
let now: Data
const notify = vi.fn()
const settle = (ms = 40) => act(() => new Promise((done) => setTimeout(done, ms)))

async function open(
  content: Block[],
  opts: { locale?: 'en' | 'zh-CN'; required?: string[]; canEdit?: boolean; device?: 'desktop' | 'phone'; easy?: boolean } = {},
) {
  const { locale = 'en', required = [], canEdit = true, device = 'desktop', easy = true } = opts
  const config = buildPuckConfig(FULL_BLOCK_REGISTRY, { locale, contentLocale: 'en', requiredBlockIds: required })
  now = { root: { props: { title: 'Home' } }, content } as unknown as Data
  const state = {
    uiLocale: locale,
    contentLocale: 'en',
    canEdit,
    siteId: null,
    pageId: null,
    requiredBlockIds: required,
    tool: null,
    openTool: () => {},
    insertPlace: 'sensible',
    openLibraryAt: () => {},
    device,
    saveNow: async () => true,
    notify,
  } as EditorWindowState
  const puck = h(Puck, {
    config,
    data: now,
    onChange: (data: Data) => {
      now = data
    },
    overrides: { ...createEditorOverrides({ locale, requiredBlockIds: required, registry: FULL_BLOCK_REGISTRY }), actionBar: SectionToolbar },
    iframe: { enabled: false },
    dnd: { enableDragHandle: true },
  } as never)
  await act(async () => root.render(easy ? h(EditorWindowProvider, { value: state } as never, puck) : puck))
  await settle(100)
}
const store = () =>
  (
    window as unknown as { __PUCK_INTERNAL_DO_NOT_USE: { appStore: { getState: () => { dispatch: (a: PuckAction) => void } } } }
  ).__PUCK_INTERNAL_DO_NOT_USE.appStore.getState()
const select = async (index: number, zone = 'root:default-zone') => {
  await act(async () => store().dispatch({ type: 'setUi', ui: { itemSelector: { index, zone } } }))
  await settle()
}
const ids = () => now.content.map((b) => b.props.id)
const at = (index: number) => now.content[index] as unknown as Block
const bar = () => host.querySelector<HTMLElement>('[data-section-toolbar]')
const tool = (name: string) => bar()?.querySelector<HTMLButtonElement>(`[data-section-tool="${name}"]`) ?? null
const press = async (element: Element | null | undefined) => {
  if (!element) throw new Error('nothing to press')
  await act(async () => (element as HTMLElement).click())
  await settle()
}
const choice = (label: string) => [...(bar()?.querySelectorAll('[data-section-panel] button') ?? [])].find((b) => b.textContent === label)
const pressed = () => [...(bar()?.querySelectorAll('[data-section-panel] button[aria-pressed="true"]') ?? [])].map((b) => b.textContent)

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  notify.mockReset()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  // Puck starts a 500 ms timer on mount and never clears it
  await settle(600)
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

describe('moving, copying and deleting', () => {
  const three = () => [block('Hero', 'a'), block('CtaBanner', 'b'), block('Spacer', 'c')]

  it('moves the section one place, keeps it selected and says where it is', async () => {
    await open(three())
    await select(1)
    await press(tool('up'))
    expect(ids()).toEqual(['b', 'a', 'c'])
    expect(bar()?.dataset.sectionToolbar).toBe('b')
    expect(bar()?.querySelector('[role="status"]')?.textContent).toBe('Now number 1 of 3.')
    // at the top the button stays in reach and changes nothing
    expect(tool('up')?.getAttribute('aria-disabled')).toBe('true')
    await press(tool('up'))
    expect(ids()).toEqual(['b', 'a', 'c'])
    await press(tool('down'))
    await press(tool('down'))
    expect(ids()).toEqual(['a', 'c', 'b'])
    expect(tool('down')?.getAttribute('aria-disabled')).toBe('true')
  })

  it('copies a section with what is in it, right below, with ids of its own', async () => {
    const inner = block('Columns', 'cols', { first: [block('Heading', 'h', { text: 'Lamps' })], second: [block('Accordion', 'acc')], third: [] })
    await open([block('Hero', 'a'), block('Section', 's', { children: [inner] }), block('Spacer', 'c')])
    await select(1)
    await press(tool('copy'))
    expect(now.content).toHaveLength(4)
    expect(ids()[1]).toBe('s')
    const saved = fromPuckData(now, FULL_BLOCK_REGISTRY)
    if (!saved.ok) throw new Error(saved.issues.join('\n'))
    const text = JSON.stringify(saved.page)
    expect(text.match(/"text":"Lamps"/g)).toHaveLength(2)
    const found = [...text.matchAll(/"id":"([^"]+)"/g)].map((m) => m[1])
    expect(new Set(found).size).toBe(found.length)
    expect(bar()?.dataset.sectionToolbar).toBe(ids()[2])
    expect(notify).toHaveBeenLastCalledWith('Copied: Area with a background. The copy is right below.', 'success')
  })

  it('deletes only the section it is on, and selects no other', async () => {
    await open(three())
    await select(0)
    await press(tool('remove'))
    expect(ids()).toEqual(['b', 'c'])
    expect(bar()).toBeNull()
    expect(notify.mock.lastCall?.[0]).toContain('Undo')
  })

  it('keeps the inquiry form, also when it stands in another section', async () => {
    await open([block('Section', 's', { children: [block('InquiryForm', 'form')] }), block('Hero', 'a')], { required: ['form'] })
    await select(0)
    for (const name of ['remove', 'copy']) await press(tool(name))
    await select(0, 's:children')
    for (const name of ['remove', 'copy']) await press(tool(name))
    expect(ids()).toEqual(['s', 'a'])
    expect((at(0).props.children as Block[]).map((b) => b.props.id)).toEqual(['form'])
    expect(notify).toHaveBeenCalledTimes(4)
    expect(notify.mock.lastCall?.[0]).toContain('inquiry form')
  })

  it('moves a section inside its own column', async () => {
    await open([block('Columns', 'cols', { first: [block('Heading', 'x'), block('TextRow', 'y')], second: [], third: [] })])
    await select(1, 'cols:first')
    await press(tool('up'))
    expect((at(0).props.first as Block[]).map((b) => b.props.id)).toEqual(['y', 'x'])
    expect(bar()?.dataset.sectionToolbar).toBe('y')
  })
})

describe('looks', () => {
  it('shows the section in each look and switches with one press, keeping its words', async () => {
    await open([block('Hero', 'a', { headline: 'Lamps from Zhongshan' })])
    await select(0)
    await press(tool('look'))
    const looks = [...(bar()?.querySelectorAll<HTMLElement>('[data-look-option]') ?? [])]
    expect(looks.map((b) => b.dataset.lookOption).sort()).toEqual(['boxed', 'full-bleed', 'split'])
    for (const look of looks) expect(look.querySelector('[data-section-thumbnail="Hero"]')).not.toBeNull()
    await press(bar()?.querySelector('[data-look-option="split"]'))
    expect(at(0).props).toMatchObject({ _variant: 'split', headline: 'Lamps from Zhongshan' })
    expect(bar()?.querySelector('[data-look-option="split"]')?.getAttribute('aria-pressed')).toBe('true')
    // the panel stays open, so another look can be tried
    await press(bar()?.querySelector('[data-look-option="boxed"]'))
    expect(at(0).props._variant).toBe('boxed')
  })

  it('starts with four at most, and shows the rest when asked', async () => {
    await open([block('GlobalTrade', 'g', sampleProps(FULL_BLOCK_REGISTRY.get('GlobalTrade') as never, 'en'))])
    await select(0)
    await press(tool('look'))
    const count = () => bar()?.querySelectorAll('[data-look-option]').length ?? 0
    expect(count()).toBe(4)
    await press(choice('Show 4 more'))
    expect(count()).toBe(8)
  })

  it('has the look in use among the four, and moves no picture when another is chosen', async () => {
    const sample = sampleProps(FULL_BLOCK_REGISTRY.get('GlobalTrade') as never, 'en')
    await open([block('GlobalTrade', 'g', { ...sample, _variant: 'certificate-verify' })])
    await select(0)
    await press(tool('look'))
    const looks = () => [...(bar()?.querySelectorAll<HTMLElement>('[data-look-option]') ?? [])]
    const names = () => looks().map((b) => b.dataset.lookOption)
    const inUse = () =>
      looks()
        .filter((b) => b.getAttribute('aria-pressed') === 'true')
        .map((b) => b.dataset.lookOption)
    const before = names()
    expect(before).toHaveLength(4)
    expect(inUse()).toEqual(['certificate-verify'])
    await press(looks()[0])
    expect(at(0).props._variant).toBe(before[0])
    expect(names()).toEqual(before)
    expect(inUse()).toEqual([before[0]])
  })

  it('shows pictures in the settings of the full window, and the diagrams of today in the advanced editor', async () => {
    await open([block('Hero', 'a')])
    await select(0)
    expect(host.querySelector('[data-look-pictures="Hero"]')).not.toBeNull()
    expect(host.querySelector('[data-variant-picker]')).toBeNull()
    await act(async () => root.unmount())
    root = createRoot(host)
    await open([block('Hero', 'a')], { easy: false })
    await select(0)
    expect(host.querySelector('[data-variant-picker]')).not.toBeNull()
    expect(host.querySelector('[data-look-pictures]')).toBeNull()
  })
})

describe('columns and space', () => {
  it('sets the columns with a press, and nothing asks for a number', async () => {
    await open([block('ProductGrid', 'p', { columns: 3 }), block('Columns', 'cols', { ratio: '35:65' })])
    await select(0)
    await press(tool('columns'))
    expect(pressed()).toEqual(['3 columns'])
    await press(choice('4 columns'))
    expect(at(0).props.columns).toBe(4)
    await select(1)
    await press(tool('columns'))
    // widths dragged by hand are none of the choices
    expect(pressed()).toEqual([])
    await press(choice('Wide, then narrow'))
    expect(at(1).props.ratio).toBe('2:1')
    expect(bar()?.querySelector('input, select')).toBeNull()
  })

  it('sets the space of any section, and stores nothing for what the section does by itself', async () => {
    await open([block('Faq', 'f', { _style: { color: '#0a5c36' } }), block('Section', 's', { children: [block('Faq', 'inner')] }), block('Spacer', 'sp')])
    await select(0)
    await press(tool('space'))
    expect(pressed()).toEqual(['Medium'])
    await press(choice('Large'))
    expect(at(0).props._style).toEqual({ color: '#0a5c36', space: 'large' })
    expect(host.querySelector<HTMLElement>('#f, [data-puck-component="f"] .block-faq')?.getAttribute('style')).toContain('padding-block')
    await press(choice('Medium'))
    expect(at(0).props._style).toEqual({ color: '#0a5c36' })
    // a section with a background has steps of its own
    await select(1)
    await press(tool('space'))
    await press(choice('None'))
    expect(at(1).props).toMatchObject({ padding: 'none' })
    expect(at(1).props).not.toHaveProperty('_style')
    // inside another section there is no space to begin with
    await select(0, 's:children')
    await press(tool('space'))
    expect(pressed()).toEqual(['None'])
    await select(2)
    await press(tool('space'))
    await press(choice('Huge'))
    expect(at(2).props.size).toBe('xl')
    expect(fromPuckData(now, FULL_BLOCK_REGISTRY).ok).toBe(true)
  })
})

describe('the bar', () => {
  it('has no buttons for someone who may only look, nor outside the full window', async () => {
    await open([block('Hero', 'a')], { canEdit: false })
    await select(0)
    expect(bar()).toBeNull()
  })

  it('has a handle for dragging, names for every button, and closes a panel with Escape', async () => {
    await open([block('Hero', 'a')])
    await select(0)
    // what Puck starts a drag from
    expect(tool('drag')?.hasAttribute('data-puck-drag-handle')).toBe(true)
    for (const button of bar()?.querySelectorAll('button') ?? []) expect(button.getAttribute('aria-label')).toBeTruthy()
    await act(async () => {
      tool('up')?.focus()
      tool('up')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    })
    expect(document.activeElement).toBe(tool('down'))
    await press(tool('space'))
    expect(tool('space')?.getAttribute('aria-expanded')).toBe('true')
    await act(async () => tool('space')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
    expect(bar()?.querySelector('[data-section-panel]')).toBeNull()
  })

  it.each(['en', 'zh-CN'] as const)('uses plain words in %s', async (locale) => {
    await open([block('ProductGrid', 'p')], { locale, device: 'phone' })
    await select(0)
    for (const name of ['look', 'columns', 'space']) {
      await press(tool(name))
      const words = `${bar()?.textContent} ${[...(bar()?.querySelectorAll('[aria-label]') ?? [])].map((e) => e.getAttribute('aria-label')).join(' ')}`
      expect(words).not.toMatch(/component|container|variant|\bblock\b|\bslot\b|组件|容器|变体|区块|插槽/i)
      if (locale === 'zh-CN') expect(words).toMatch(/[\u4e00-\u9fff]/)
    }
  })
})
