// The canvas of the easy editor for the tests of Wave 2, lane "canvas": the real Puck, its canvas frame and CanvasClickEdit.
// Also: which blocks carry a link or an icon, read from the schemas of the registry, so that a new block is tested by itself.
// The names of the data attributes are the agreed interface of links and icons on the canvas; see each helper.
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import { type BlockDefinition, ICONS } from '@platform/sitespec'
import { Puck } from '@puckeditor/core'
import { act, createElement as h, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { expect, vi } from 'vitest'
import { z } from 'zod'
import { CanvasClickEdit } from '@/editor/canvas-click-edit'
import { type EditorPlaceProps, EditorWindowProvider } from '@/editor/editor-window-context'
import { buildPuckConfig } from '@/editor/puck-config'
import { sampleProps } from '@/editor/section-catalog'
import { type CanvasSite, CanvasSiteProvider } from '@/editor/storefront-block'

export type Lang = 'en' | 'zh-CN'
export type Props = Record<string, unknown>
export type Block = { type: string; props: Props }
export const LANGS: Lang[] = ['en', 'zh-CN']

export const FACT = '11111111-1111-4111-8111-111111111111'
export const KNOWN_PAGE = '33333333-3333-4333-8333-333333333333'
export const GONE_PAGE = '44444444-4444-4444-8444-444444444444'
export const PRODUCT = '55555555-5555-4555-8555-555555555555'

export const def = (type: string): BlockDefinition => {
  const found = FULL_BLOCK_REGISTRY.get(type)
  if (!found) throw new Error(type)
  return found
}
export const make = (type: string, id: string, props: object = {}): Block => ({
  type,
  props: { ...structuredClone(def(type).defaults as Props), ...props, id },
})
export const at = (value: unknown, path: string): unknown => path.split('.').reduce<unknown>((inner, key) => (inner as Props | undefined)?.[key], value)
/** A copy with one value replaced; undefined takes the key out */
export const withAt = <T>(value: T, path: string, next: unknown): T => {
  const copy = structuredClone(value)
  const keys = path.split('.')
  const last = keys.pop() as string
  const holder = (keys.length ? at(copy, keys.join('.')) : copy) as Props
  if (next === undefined) delete holder[last]
  else holder[last] = next
  return copy
}

// ---------------------------------------------------------------- what the registry says

type Json = {
  type?: string
  const?: unknown
  enum?: unknown[]
  format?: string
  minimum?: number
  minLength?: number
  minItems?: number
  required?: string[]
  properties?: Record<string, Json>
  items?: Json
  anyOf?: Json[]
  oneOf?: Json[]
}
const schemaOf = (block: BlockDefinition) => z.toJSONSchema(block.props, { unrepresentable: 'any', io: 'input' }) as Json
const branches = (schema: Json): Json[] => schema.oneOf ?? schema.anyOf ?? [schema]
const isLink = (schema: Json) => {
  const kinds = branches(schema).map((one) => one.properties?.kind?.const)
  return ['inquiry', 'url', 'page'].every((kind) => kinds.includes(kind))
}
const isIcon = (schema: Json) => ICONS.every((name) => schema.enum?.includes(name))
const isArticle = (schema: Json) => schema.properties?.blocks?.type === 'array'

export interface Carrier {
  readonly block: BlockDefinition
  readonly kind: 'link' | 'icon' | 'article'
  /** `*` stands for every entry of a list */
  readonly path: string
  readonly none: boolean
}
/** Every place of every block for a link, an icon, or an article (which can hold links between its words) */
export const CARRIERS: readonly Carrier[] = FULL_BLOCK_REGISTRY.list().flatMap((block) => {
  const out: Carrier[] = []
  const walk = (schema: Json, path: string[]): void => {
    const add = (kind: Carrier['kind']) => {
      const carrier = { block, kind, path: path.join('.'), none: schema.enum?.includes('none') === true }
      if (!out.some((one) => one.path === carrier.path)) out.push(carrier)
    }
    const kind = isLink(schema) ? 'link' : isIcon(schema) ? 'icon' : isArticle(schema) ? 'article' : null
    if (kind) add(kind)
    else
      for (const branch of branches(schema)) {
        for (const [key, inner] of Object.entries(branch.properties ?? {})) walk(inner, [...path, key])
        if (branch.items) walk(branch.items, [...path, '*'])
      }
  }
  walk(schemaOf(block), [])
  return out
})
export const carriersOf = (kind: Carrier['kind']) => CARRIERS.filter((one) => one.kind === kind)

function smallest(schema: Json): unknown {
  const [one = schema] = branches(schema)
  if (one !== schema) return smallest(one)
  if ('const' in schema) return schema.const
  if (schema.enum) return schema.enum[0]
  if (schema.type === 'string') return schema.format === 'uuid' ? PRODUCT : 'Words'
  if (schema.type === 'number' || schema.type === 'integer') return schema.minimum ?? 1
  if (schema.type === 'boolean') return false
  if (schema.type === 'array') return Array.from({ length: schema.minItems ?? 0 }, () => smallest(schema.items ?? {}))
  return Object.fromEntries((schema.required ?? []).map((key) => [key, smallest(schema.properties?.[key] ?? {})]))
}

/** The example of a block with `value(n)` in every place this carrier names, two of them where it is a list */
export function filled({ block, path }: Carrier, value: (n: number) => unknown): { props: Props; places: string[] } {
  const places: string[] = []
  const fill = (now: unknown, schema: Json, keys: string[], done: string[]): unknown => {
    const [key, ...rest] = keys
    if (key === undefined) {
      places.push(done.join('.'))
      return value(places.length)
    }
    if (key === '*') {
      const items = branches(schema).find((one) => one.items)?.items as Json
      const list = Array.isArray(now) ? [...now] : []
      while (list.length < 2) list.push(list.length ? structuredClone(list[0]) : smallest(items))
      return list.map((item, n) => fill(item, items, rest, [...done, String(n)]))
    }
    const branch = branches(schema).find((one) => one.properties?.[key]) as Json
    const kind = branch.properties?.kind?.const
    const fits = now !== null && typeof now === 'object' && (kind === undefined || (now as Props).kind === kind)
    const holder = (fits ? { ...now } : smallest(branch)) as Props
    // a link is only drawn with words of its own
    for (const [name, one] of Object.entries(branch.properties ?? {})) if (/Label$/.test(name) && one.type === 'string') holder[name] ??= 'Own label'
    holder[key] = fill(holder[key], branch.properties?.[key] as Json, rest, [...done, key])
    return holder
  }
  const props = fill(sampleProps(block, 'en'), schemaOf(block), path.split('.'), []) as Props
  expect(block.props.safeParse(own(props)).error?.issues ?? [], `${block.type} ${path}`).toEqual([])
  return { props, places }
}
/** Saving refuses any change to a property that holds a confirmed fact, so a link or an icon beside one cannot be changed */
export const besideFact = (props: Props, path: string) => JSON.stringify(props[path.split('.')[0] as string] ?? null).includes('"$fact"')
export const own = (props: Props) => Object.fromEntries(Object.entries(props).filter(([key]) => key !== 'id' && !key.startsWith('_')))

// ---------------------------------------------------------------- the editor

const menuEntry = (label: string) => ({ label: { en: label, 'zh-CN': label }, link: { kind: 'url', href: 'https://menu.example/' } })
export const SITE = {
  attachmentCopy: {},
  basketAddLabel: '',
  chatCopy: { dialogTitle: '', welcomeMessage: '', launcherLabel: '' },
  records: {
    settings: {
      defaultLocale: 'en',
      contact: {},
      header: { inquiryButton: { enabled: true, label: {} }, nav: [menuEntry('From the menu')] },
    },
    pages: [{ id: KNOWN_PAGE, route: '/about' }],
    products: [{ id: PRODUCT, name: 'Lamp', summary: '', detailHref: '/p/1', image: null }],
    productSpecRows: {},
    certificateNames: [],
    inquiryHref: '/inquiry',
  },
} as unknown as CanvasSite

interface PuckState {
  dispatch: (action: unknown) => void
  history: { back: () => void; histories: unknown[] }
  state: { data: { content: Block[] }; ui: { itemSelector: { index: number; zone?: string } | null } }
}
export const store = () =>
  (window as unknown as { __PUCK_INTERNAL_DO_NOT_USE: { appStore: { getState: () => PuckState } } }).__PUCK_INTERNAL_DO_NOT_USE.appStore.getState()
export const content = () => store().state.data.content
const find = (blocks: readonly unknown[], id: string): Block | undefined => {
  for (const block of blocks as Block[]) {
    if (block?.props?.id === id) return block
    for (const value of Object.values(block?.props ?? {})) {
      const inside = Array.isArray(value) ? find(value, id) : undefined
      if (inside) return inside
    }
  }
  return undefined
}
export const props = (id: string): Props => {
  const block = find(content(), id)
  if (!block) throw new Error(`${id} is not on the page`)
  return block.props
}

export const notify = vi.fn()
let host: HTMLDivElement | undefined
let root: Root | undefined
export const settle = (ms = 60) => act(async () => new Promise((done) => setTimeout(done, ms)))

export interface OpenOptions {
  ui?: Lang
  canEdit?: boolean
  site?: CanvasSite | null
  /** false: Puck alone, as in the advanced editor */
  clickEdit?: boolean
}
export async function open(blocks: Block[], { ui = 'en', canEdit = true, site = SITE, clickEdit = true }: OpenOptions = {}) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  notify.mockReset()
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  const place: EditorPlaceProps = { uiLocale: ui, contentLocale: 'en', canEdit, siteId: null, pageId: null, requiredBlockIds: [] }
  const page = h(Puck.Preview)
  const puck = h(
    Puck,
    {
      config: buildPuckConfig(FULL_BLOCK_REGISTRY, { locale: ui, factValues: { [FACT]: '120 people' } }),
      data: { root: { props: { title: 'Home' } }, content: structuredClone(blocks) },
    } as never,
    clickEdit ? h(CanvasClickEdit, place as never, page) : (page as ReactNode),
  )
  const inWindow = h(EditorWindowProvider, { value: { ...place, notify } } as never, puck)
  await act(async () => root?.render(h(CanvasSiteProvider, { locale: 'en', load: async () => site } as never, inWindow)))
  await settle(300)
}
export async function close() {
  await act(async () => root?.unmount())
  host?.remove()
  host = undefined
  root = undefined
  vi.unstubAllGlobals()
}

/** The window and the frame of the canvas */
const documents = () => [document, ...[...document.querySelectorAll('iframe')].map((frame) => frame.contentDocument as Document)].filter(Boolean)
export const everywhere = (selector: string) => documents().flatMap((doc) => [...doc.querySelectorAll<HTMLElement>(selector)])
export const one = (selector: string): HTMLElement => {
  const found = everywhere(selector)
  if (found.length !== 1) throw new Error(`${found.length} elements for ${selector}, not one`)
  return found[0] as HTMLElement
}
export const canvas = (id: string) => one(`[data-puck-component="${id}"]`)
export const typing = () => everywhere('[data-ec-typing]')[0] ?? null
export const focused = () => {
  const inFrame = documents()
    .slice(1)
    .map((doc) => doc.activeElement)
    .find((element) => element && element.nodeName !== 'BODY')
  return document.activeElement && !['BODY', 'IFRAME'].includes(document.activeElement.nodeName) ? document.activeElement : (inFrame ?? null)
}

const viewOf = (element: Element) => element.ownerDocument.defaultView as unknown as typeof globalThis
/** A click; true when the browser would have followed it, as it does a link */
export const click = async (element: Element | null | undefined): Promise<boolean> => {
  if (!element) throw new Error('there is nothing to click')
  let followed = true
  await act(async () => {
    followed = element.dispatchEvent(new (viewOf(element).MouseEvent)('click', { bubbles: true, cancelable: true }))
  })
  await settle()
  return followed
}
export const press = async (element: Element, key: string) => {
  await act(async () => {
    const went = element.dispatchEvent(new (viewOf(element).KeyboardEvent)('keydown', { key, bubbles: true, cancelable: true }))
    // what a browser does by itself with Escape in a modal <dialog>
    const box = key === 'Escape' && went ? (element.closest('dialog[open]') as HTMLDialogElement | null) : null
    if (box?.open && box.dispatchEvent(new (viewOf(box).Event)('cancel', { cancelable: true }))) box.close()
  })
  await settle()
}
export const enterText = async (input: Element | null | undefined, words: string) => {
  if (!input) throw new Error('there is no field to type in')
  await act(async () => {
    Object.getOwnPropertyDescriptor(viewOf(input).HTMLInputElement.prototype, 'value')?.set?.call(input, words)
    input.dispatchEvent(new (viewOf(input).Event)('input', { bubbles: true }))
  })
}
export const select = async (id: string) => {
  const search = (blocks: readonly unknown[], zone: string): { index: number; zone: string } | null => {
    for (const [index, block] of (blocks as Block[]).entries()) {
      if (block?.props?.id === id) return { index, zone }
      for (const [key, value] of Object.entries(block?.props ?? {})) {
        const inside = Array.isArray(value) ? search(value, `${block.props.id}:${key}`) : null
        if (inside) return inside
      }
    }
    return null
  }
  const itemSelector = search(content(), 'root:default-zone')
  if (!itemSelector) throw new Error(`${id} is not on the page`)
  await act(async () => store().dispatch({ type: 'setUi', ui: { itemSelector }, recordHistory: false }))
  await settle()
}
/** Puck gathers what changes within a quarter of a second into one step */
export const PAUSE = 400
export const undo = async () => {
  await settle(PAUSE)
  await act(async () => store().history.back())
  await settle()
}

// ---------------------------------------------------------------- links and icons on the canvas

/** The "Link" button beside the words of the button that was clicked */
export const linkButtons = () => everywhere('button[data-ec-link-open]')
/** Presses it: in a browser the focus leaves the words that were being typed over, which happy-dom does not do across frames */
export const pressLinkButton = async () => {
  const field = typing()
  if (field) await act(async () => field.dispatchEvent(new (viewOf(field).FocusEvent)('blur')))
  return click(linkButtons()[0])
}
export const linkPanel = () => everywhere('[data-ec-link-panel]')[0] ?? null
export const iconPanel = () => everywhere('[data-ec-icon-panel]')[0] ?? null
export const icons = () => [...(iconPanel()?.querySelectorAll<HTMLElement>('[data-icon-option]') ?? [])]
export const iconOption = (name: string) => icons().find((option) => option.dataset.iconOption === name)
/** The links and icons of the selected section, as buttons for the keyboard */
export const parts = () => everywhere('button[data-ec-part]')
export const part = (path: string) => parts().find((button) => button.dataset.ecPath === path)
export const hrefField = () => linkPanel()?.querySelector<HTMLInputElement>('input[type="url"]') ?? null
export const kindField = () => linkPanel()?.querySelector<HTMLSelectElement>('select') ?? null
export const chooseKind = async (kind: string) => {
  const list = kindField()
  if (!list) throw new Error('the panel has no list of link targets')
  await act(async () => {
    list.value = kind
    list.dispatchEvent(new Event('change', { bubbles: true }))
  })
}
export const apply = () => click(linkPanel()?.querySelector('button[data-ec-link-apply]'))
/** What the merchant is told: a message of the window, or a note beside what was clicked */
export const said = () =>
  [...notify.mock.calls.map(([words]) => String(words)), ...everywhere('[data-ec-link-note]').map((note) => note.textContent)].join('\n')

export const textNodes = (box: Element) => {
  const walker = box.ownerDocument.createTreeWalker(box, 4)
  const out: Text[] = []
  while (walker.nextNode()) out.push(walker.currentNode as Text)
  return out
}
/** happy-dom has no layout, so where a click lands is said here: in this node, on this element */
export const clickAt = async (node: Node, offset: number, target: Element) => {
  const doc = target.ownerDocument
  Object.assign(doc, { caretPositionFromPoint: () => ({ offsetNode: node, offset }), elementsFromPoint: () => [] })
  try {
    return await click(target)
  } finally {
    Object.assign(doc, { caretPositionFromPoint: undefined, elementsFromPoint: undefined })
  }
}
/** A click on the words of a link, or on the link itself where it has none */
export const clickLink = async (link: Element) => {
  const words = textNodes(link).find((node) => node.data.trim() !== '')
  return words ? clickAt(words, 1, words.parentElement as Element) : click(link)
}
