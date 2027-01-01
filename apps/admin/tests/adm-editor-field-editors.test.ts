// @vitest-environment happy-dom
// The page editor offered 23 block properties only as a summary ("all", "3 items"): the products of a grid, its columns, table
// headings, price plans, a video. 21 now have an editor, and everything an editor writes is accepted by the block's own schema.
// Real Puck fields and real blocks; only the catalog lists are stand-ins (adm-editor-catalog-choices.test.ts reads real ones).
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import type { BlockDefinition } from '@platform/sitespec'
import { act, createElement as h, type ReactElement, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CatalogChoices } from '@/app/editor/catalog-choices-action'
import { type PlatformField, videoFromLink } from '@/editor/fields'
import { fieldsForBlock } from '@/editor/puck-config'

const catalog = vi.hoisted(() => ({ load: vi.fn() }))
vi.mock('@/app/editor/catalog-choices-action', () => ({ loadCatalogChoicesAction: catalog.load }))

const P = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222', '33333333-3333-4333-8333-333333333333'] as const
const C = ['44444444-4444-4444-8444-444444444444', '55555555-5555-4555-8555-555555555555'] as const
const FACT = { $fact: '66666666-6666-4666-8666-666666666666' }
const CHOICES: CatalogChoices = {
  products: [
    { id: P[0], nameZh: '路灯', nameEn: 'Street light', code: 'SL-1', live: true },
    { id: P[1], nameZh: '投光灯', nameEn: null, code: 'FL-2', live: false },
    { id: P[2], nameZh: '工矿灯', nameEn: 'High bay', code: null, live: true },
  ],
  categories: [
    { id: C[0], path: '灯具 / 户外', slug: 'outdoor' },
    { id: C[1], path: '灯具 / 室内', slug: 'indoor' },
  ],
}

type AnyField = PlatformField & { options?: { value: unknown }[] }
const defOf = (type: string) => FULL_BLOCK_REGISTRY.get(type) as BlockDefinition
const fieldsOf = (type: string, locale: 'en' | 'zh-CN' = 'en') =>
  fieldsForBlock(defOf(type), locale, { [FACT.$fact]: '$120' }) as unknown as Record<string, AnyField>

let host: HTMLDivElement
let root: Root
let current: Record<string, unknown>
let setOutside: (value: unknown) => void
/** What the block's schema refused; an assertion inside an event handler would only be logged */
let refused: unknown[]

beforeEach(() => {
  refused = []
  catalog.load.mockReset().mockResolvedValue(CHOICES)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
  expect(refused).toEqual([])
})

function Host({ def, field, name }: { def: BlockDefinition; field: AnyField; name: string }): ReactElement {
  const [value, setValue] = useState(current[name])
  setOutside = (next) => {
    current = { ...current, [name]: next }
    setValue(next)
  }
  return h(field.render as unknown as (p: Record<string, unknown>) => ReactElement, {
    field,
    name,
    id: `x_${name}`,
    value,
    onChange: (next: unknown) => {
      const { [name]: _, ...rest } = current
      current = next === undefined ? rest : { ...current, [name]: next }
      const parsed = def.props.safeParse(current)
      if (!parsed.success) refused.push([`${def.type}.${name}`, parsed.error.issues])
      setValue(next)
    },
  })
}

let opened = 0
/** One property of a block in its editor. `current` holds the block's properties as saved */
async function open(type: string, key: string, over: Record<string, unknown> = {}, opts: { locale?: 'en' | 'zh-CN'; metadata?: object } = {}) {
  const def = defOf(type)
  const field = { ...fieldsOf(type, opts.locale)[key], ...(opts.metadata ? { metadata: opts.metadata } : {}) } as AnyField
  current = { ...structuredClone(def.defaults as Record<string, unknown>), ...over }
  await act(async () => root.render(h(Host, { key: ++opened, def, field, name: key })))
}
const $ = <T extends Element>(selector: string, at: ParentNode = document) => at.querySelector(selector) as T
const all = <T extends Element>(selector: string, at: ParentNode = document) => [...at.querySelectorAll<T>(selector)]
const press = (element: Element | undefined) => act(async () => (element as HTMLElement).click())
const unfinished = () => $('[data-unfinished]') !== null
async function choose(kind: string) {
  await act(async () => {
    const select = $<HTMLSelectElement>('select')
    select.value = JSON.stringify({ value: kind })
    select.dispatchEvent(new Event('change', { bubbles: true }))
  })
}
async function type(input: Element | undefined, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value)
    input?.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
/** The rows of Puck's list, by the text it shows for each */
const rows = (at: ParentNode = document) => all('[data-dnd-container] > div', at)
const summaries = () => rows().map((row) => row.firstElementChild?.textContent)
const add = (at: ParentNode = document) => all<HTMLButtonElement>('button[class*="addButton"]', at).at(-1)
const remove = (row: Element | undefined) => all<HTMLButtonElement>('button[title="Delete"]', row).at(0)
const pick = async (id: string) => {
  if (!$('[data-option-value]')) await press($('[data-slot="multi-select-trigger"]'))
  await press($(`[data-option-value="${id}"]`))
}

describe('which properties have an editor', () => {
  it('leaves read-only only the two that are confirmed in the fact ledger', () => {
    const left = FULL_BLOCK_REGISTRY.list().flatMap((def) =>
      Object.entries(fieldsOf(def.type))
        .filter(([, field]) => field.editorKind === 'readonly-json')
        .map(([key]) => `${def.type}.${key}`),
    )
    expect(left).toEqual(['CertificateWall.source', 'ChatLauncher.publishedFactsSummary'])
  })

  it('offers the numbers of columns as a choice of numbers', () => {
    for (const [block, options] of [
      ['ProductGrid', [2, 3, 4]],
      ['Grid', [2, 3, 4]],
      ['CategoryGrid', [2, 3, 4]],
      ['ArticleList', [2, 3]],
    ] as const) {
      expect(fieldsOf(block).columns?.type).toBe('select')
      expect(fieldsOf(block).columns?.options?.map((o) => o.value)).toEqual(options)
    }
  })

  it('names every field above its editor in both languages', async () => {
    for (const def of FULL_BLOCK_REGISTRY.list()) {
      for (const [key, field] of Object.entries(fieldsOf(def.type))) {
        if (!['catalog', 'words', 'table', 'plan', 'video'].includes(field.editorKind ?? '')) continue
        for (const [locale, words] of [
          ['en', /^[A-Z][a-z]+/],
          ['zh-CN', /^[\u4e00-\u9fff]+/],
        ] as const) {
          await open(def.type, key, {}, { locale })
          expect($('[data-editor-kind] > span').textContent, `${def.type}.${key}`).toMatch(words)
          expect($('[data-editor-kind] > span').textContent).not.toBe(key)
        }
      }
    }
  })
})

describe('products and categories', () => {
  it('saves nothing before the first product, then the products in the order picked', async () => {
    await open('ProductGrid', 'source')
    await choose('manual')
    expect(current.source).toEqual({ kind: 'all' })
    expect(unfinished()).toBe(true)

    await pick(P[1])
    await pick(P[0])
    expect(current.source).toEqual({ kind: 'manual', productIds: [P[1], P[0]] })
    expect(unfinished()).toBe(false)
    // no English name yet, so its own name; and a product that is not live says so
    expect(summaries()).toEqual(['投光灯 · FL-2 (not live)', 'Street light · SL-1'])
    // a picked product is not offered again, and Puck's list offers neither an empty entry nor a copy
    expect(all('[data-option-value]').map((o) => o.getAttribute('data-option-value'))).toEqual([P[2]])
    expect(add()).toBeUndefined()
    expect(all<HTMLButtonElement>('button[title="Duplicate"]').every((b) => b.disabled)).toBe(true)

    await press(remove(rows()[0]))
    expect(current.source).toEqual({ kind: 'manual', productIds: [P[0]] })
    // a hand-picked grid needs one product
    expect(remove(rows()[0])?.disabled).toBe(true)
  })

  it('saves the category picked, and keeps the last source while none is', async () => {
    await open('ProductGrid', 'source')
    await choose('category')
    expect(current.source).toEqual({ kind: 'all' })
    await pick(C[0])
    expect(current.source).toEqual({ kind: 'category', categoryId: C[0] })
    expect($('[data-slot="multi-select-tag"]').textContent).toBe('灯具 / 户外 (outdoor)')
    await pick(C[1])
    expect(current.source).toEqual({ kind: 'category', categoryId: C[1] })
    await press($('[aria-label^="Remove"]'))
    expect(current.source).toEqual({ kind: 'category', categoryId: C[1] })
    expect(unfinished()).toBe(true)
    await choose('current_category')
    expect(current.source).toEqual({ kind: 'current_category' })
    expect(unfinished()).toBe(false)
  })

  it('takes the specs of one product', async () => {
    await open('SpecTable', 'source')
    await choose('product')
    await pick(P[2])
    expect(current.source).toEqual({ kind: 'product', productId: P[2] })
  })

  it('stops at the most products a block takes, and can take them all away', async () => {
    const more = Array.from({ length: 13 }, (_, i) => `77777777-7777-4777-8777-7777777777${String(i).padStart(2, '0')}`)
    catalog.load.mockResolvedValue({ ...CHOICES, products: more.map((id, i) => ({ id, nameZh: `n${i}`, nameEn: null, code: null, live: true })) })
    await open('RelatedProducts', 'productIds', { productIds: more.slice(0, 11) })
    await pick(more[11] as string)
    expect(current.productIds).toEqual(more.slice(0, 12))
    expect($<HTMLButtonElement>('[data-slot="multi-select-trigger"]').disabled).toBe(true)
    for (let i = 0; i < 12; i++) await press(remove(rows()[0]))
    expect(current.productIds).toEqual([])
  })

  it('keeps a product that is no longer in the catalog, and says so', async () => {
    await open('RelatedProducts', 'productIds', { productIds: [C[0], P[0]] })
    expect(summaries()).toEqual(['No longer in your catalog', 'Street light · SL-1'])
    expect(current.productIds).toEqual([C[0], P[0]])
  })

  it('says when the catalog could not be read, and reads it again', async () => {
    catalog.load.mockResolvedValueOnce(null)
    await open('ProductGrid', 'source', { source: { kind: 'manual', productIds: [P[0]] } })
    expect($('[role="alert"]').textContent).toContain('Your catalog could not be read.')
    await press($('[role="alert"] button'))
    expect($('[role="alert"]')).toBeNull()
    expect(summaries()).toEqual(['Street light · SL-1'])
  })

  it('starts again from the saved value when it changes elsewhere, such as by an undo', async () => {
    await open('RelatedProducts', 'productIds')
    await pick(P[0])
    await act(async () => setOutside([P[2], P[1]]))
    expect(summaries()).toEqual(['High bay', '投光灯 · FL-2 (not live)'])
    await pick(P[0])
    expect(current.productIds).toEqual([P[2], P[1], P[0]])
  })
})

describe('lists of words, tables and price plans', () => {
  it('writes an entry the page accepts to every list of words', async () => {
    let lists = 0
    for (const def of FULL_BLOCK_REGISTRY.list()) {
      for (const [key, field] of Object.entries(fieldsOf(def.type))) {
        if (field.editorKind !== 'words') continue
        lists += 1
        await open(def.type, key)
        const before = current[key] as string[]
        await press(add())
        expect(current[key], 'an empty entry is not content').toEqual(before)
        await press(rows().at(-1)?.firstElementChild ?? undefined)
        const input = all<HTMLInputElement>('input[type="text"]').at(-1)
        expect(input?.maxLength).toBeGreaterThan(0)
        await type(input, 'New')
        expect(current[key], `${def.type}.${key}`).toEqual([...before, 'New'])
      }
    }
    expect(lists).toBe(8)
  })

  it('keeps the last heading of a table until another one is typed', async () => {
    await open('DataTable', 'headers', { headers: ['Size'] })
    expect(remove(rows()[0])?.disabled).toBe(true)
    await press(rows()[0]?.firstElementChild ?? undefined)
    await type($('input[type="text"]'), '')
    expect(current.headers).toEqual(['Size'])
    expect(unfinished()).toBe(true)
    await type($('input[type="text"]'), 'Width')
    expect(current.headers).toEqual(['Width'])
    expect(unfinished()).toBe(false)
  })

  it('edits a table row by the headings beside it', async () => {
    await open('DataTable', 'rows', { rows: [['M8', '10']] }, { metadata: { headers: ['Size', 'Length', 'Finish'] } })
    await press(rows()[0]?.firstElementChild ?? undefined)
    expect(all('label > span').map((s) => s.textContent)).toEqual(['Size', 'Length', 'Finish'])
    await type(all('input[type="text"]')[2], 'Zinc')
    expect(current.rows).toEqual([['M8', '10', 'Zinc']])
    await press(add())
    expect(current.rows).toEqual([
      ['M8', '10', 'Zinc'],
      ['', '', ''],
    ])
    expect(summaries()).toEqual(['M8 · 10 · Zinc', '(empty)'])
  })

  it('writes a price plan once it has a name, with what it includes and its button', async () => {
    await open('Pricing', 'plan')
    await press(add())
    expect(unfinished()).toBe(true)
    expect(current.plan).toEqual({ kind: 'tiers', tiers: [{ name: 'Standard', features: [] }] })
    const added = () => rows($('[data-dnd-container]').parentElement as Element)
    await press(added()[1]?.firstElementChild ?? undefined)
    await type($('input[type="text"]'), 'Pro')
    expect(current.plan).toEqual({
      kind: 'tiers',
      tiers: [
        { name: 'Standard', features: [] },
        { name: 'Pro', features: [] },
      ],
    })
    await press($('[data-editor-kind="button"] button'))
    expect((current.plan as { tiers: unknown[] }).tiers[1]).toMatchObject({ name: 'Pro', action: { link: { kind: 'inquiry' } } })
    expect(unfinished()).toBe(false)
  })

  it('locks a value that shows confirmed facts, because saving refuses a change to it', async () => {
    for (const [block, key, value] of [
      ['Pricing', 'plan', { kind: 'tiers', tiers: [{ name: 'Standard', features: ['a'], price: FACT }] }],
      ['Pricing', 'plan', { kind: 'ladder', rows: [{ quantityLabel: '1-99', price: FACT }] }],
      ['SpecTable', 'source', { kind: 'rows', rows: [{ label: 'Size', value: FACT }] }],
      ['DataTable', 'rows', [['Price', FACT]]],
    ] as const) {
      await open(block, key, { [key]: value })
      expect(all('input, select, button'), `${block}.${key}`).toEqual([])
      expect(host.textContent).toContain('$120')
      expect($('a').getAttribute('href')).toBe(`/facts?focus=${FACT.$fact}`)
    }
  })
})

describe('videos', () => {
  it('reads the video out of the links people paste', () => {
    for (const link of [
      'https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=3',
      'https://youtu.be/dQw4w9WgXcQ?si=x',
      ' https://m.youtube.com/shorts/dQw4w9WgXcQ ',
      'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ',
    ]) {
      expect(videoFromLink(link)).toEqual({ provider: 'youtube', videoId: 'dQw4w9WgXcQ' })
    }
    expect(videoFromLink('https://vimeo.com/channels/staff/123456789')).toEqual({ provider: 'vimeo', videoId: '123456789' })
    for (const link of [
      '',
      'dQw4w9WgXcQ',
      'https://example.com/watch?v=dQw4w9WgXcQ',
      'https://youtube.com.example.com/embed/dQw4w9WgXcQ',
      'https://youtu.be/',
    ]) {
      expect(videoFromLink(link), link).toBeNull()
    }
  })

  it('saves a video only when the link names one, and clears it the way the block stores "none"', async () => {
    let videos = 0
    for (const def of FULL_BLOCK_REGISTRY.list()) {
      const field = fieldsOf(def.type).video
      if (field?.editorKind !== 'video') continue
      videos += 1
      await open(def.type, 'video')
      const none = current.video
      const input = $('input[type="url"]')
      await type(input, 'https://youtu.be/dQw4')
      expect(current.video).toEqual(none)
      expect(unfinished()).toBe(true)
      await type(input, 'https://youtu.be/dQw4w9WgXcQ')
      expect(current.video).toEqual({ provider: 'youtube', videoId: 'dQw4w9WgXcQ' })
      expect($<HTMLInputElement>('input[type="url"]').value, 'the link stays as typed').toBe('https://youtu.be/dQw4w9WgXcQ')
      await type(input, '')
      expect(current.video, def.type).toEqual(none)
      expect(unfinished()).toBe(false)
    }
    expect(videos).toBe(4)
  })
})
