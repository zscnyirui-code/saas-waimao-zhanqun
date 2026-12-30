// @vitest-environment happy-dom
// The page editor offered 23 block properties only as a summary ("all", "3 items"): the source of a product grid, its
// columns, table headings, a price plan, a video. Each now has an editor, and what it writes is what the page accepts.
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import type { BlockDefinition } from '@platform/sitespec'
import { act, createElement as h, type ReactElement, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { EditorCatalogChoices } from '@/editor/catalog-choices'
import type { PlatformField } from '@/editor/fields'
import { fieldsForBlock } from '@/editor/puck-config'
import { videoFromLink } from '@/editor/structured-field'

const P = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222', '33333333-3333-4333-8333-333333333333'] as const
const C = ['44444444-4444-4444-8444-444444444444', '55555555-5555-4555-8555-555555555555'] as const
const FACT = '66666666-6666-4666-8666-666666666666'
const choices: EditorCatalogChoices = {
  products: [
    { id: P[0], name: 'Street light', sku: 'SL-1' },
    { id: P[1], name: 'Flood light', sku: 'FL-2' },
    { id: P[2], name: 'High bay' },
  ],
  categories: [
    { id: C[0], name: 'Outdoor', path: 'Lighting / Outdoor' },
    { id: C[1], name: 'Indoor', path: 'Lighting / Indoor' },
  ],
}

type AnyField = PlatformField & { options?: { value: unknown }[] }
const defOf = (type: string) => FULL_BLOCK_REGISTRY.get(type) as BlockDefinition
const fieldsOf = (type: string, offered: EditorCatalogChoices | undefined = choices) =>
  fieldsForBlock(defOf(type), 'en', { [FACT]: '$120' }, undefined, offered) as unknown as Record<string, AnyField>

let host: HTMLDivElement
let root: Root
let current: Record<string, unknown>
/** What the page refused; an assertion inside an event handler would only be logged */
let refused: unknown[]
beforeEach(() => {
  refused = []
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  expect(refused).toEqual([])
})

function Host({ def, field, name }: { def: BlockDefinition; field: AnyField; name: string }): ReactElement {
  const [value, setValue] = useState(current[name])
  const Render = field.render as unknown as (p: Record<string, unknown>) => ReactElement
  return h(Render, {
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

/** One property of a block in its editor; `current` holds the block's properties, and every write must be saveable */
async function open(type: string, key: string, over: Record<string, unknown> = {}, offered?: EditorCatalogChoices) {
  const def = defOf(type)
  const field = fieldsOf(type, offered)[key] as AnyField
  current = { ...structuredClone(def.defaults as Record<string, unknown>), ...over }
  await act(async () => root.render(h(Host, { key: `${type}.${key}`, def, field, name: key })))
}
const $ = <T extends Element>(selector: string) => host.querySelector(selector) as T
async function choose(select: HTMLSelectElement, value: string) {
  await act(async () => {
    select.value = value
    select.dispatchEvent(new Event('change', { bubbles: true }))
  })
}
async function type(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
const press = (el: HTMLElement) => act(async () => el.click())

describe('every block property has an editor', () => {
  it('leaves read-only only what is confirmed in the fact ledger', () => {
    const left = FULL_BLOCK_REGISTRY.list().flatMap((def) =>
      Object.entries(fieldsOf(def.type))
        .filter(([, field]) => field.editorKind === 'readonly-json')
        .map(([key]) => `${def.type}.${key}`),
    )
    expect(left).toEqual(['CertificateWall.source', 'ChatLauncher.publishedFactsSummary'])
  })

  it('offers the numbers of columns as a choice of numbers', () => {
    for (const [type, options] of [
      ['ProductGrid', [2, 3, 4]],
      ['Grid', [2, 3, 4]],
      ['CategoryGrid', [2, 3, 4]],
      ['ArticleList', [2, 3]],
    ] as const) {
      expect(fieldsOf(type).columns?.type).toBe('select')
      expect(fieldsOf(type).columns?.options?.map((o) => o.value)).toEqual(options)
    }
  })

  it('adds an entry the page accepts to every list that can take one', async () => {
    let added = 0
    for (const def of FULL_BLOCK_REGISTRY.list()) {
      for (const [key, field] of Object.entries(fieldsOf(def.type))) {
        if (field.editorKind !== 'list') continue
        await open(def.type, key)
        const add = [...host.querySelectorAll<HTMLButtonElement>('[data-list-action="add"]')].at(-1)
        if (!add || add.disabled) continue
        await press(add) // afterEach checks what was written
        added += 1
      }
    }
    expect(added).toBeGreaterThan(30)
  })
})

describe('products and categories', () => {
  it('shows chosen products in the chosen order and saves nothing before the first choice', async () => {
    await open('ProductGrid', 'source')
    await choose($('[data-kind-select]'), 'manual')
    expect(current.source).toEqual({ kind: 'all' })
    expect($('[data-waiting-for-choice]')).not.toBeNull()

    await press($(`[data-product-option="${P[1]}"]`))
    await press($(`[data-product-option="${P[0]}"]`))
    expect(current.source).toEqual({ kind: 'manual', productIds: [P[1], P[0]] })
    expect($('[data-waiting-for-choice]')).toBeNull()

    await press($(`[data-chosen-product="${P[0]}"] [data-list-action="move-up"]`))
    expect(current.source).toEqual({ kind: 'manual', productIds: [P[0], P[1]] })
    await press($(`[data-product-option="${P[0]}"]`))
    expect(current.source).toEqual({ kind: 'manual', productIds: [P[1]] })
    // a hand-picked grid needs one product
    expect($<HTMLInputElement>(`[data-product-option="${P[1]}"]`).disabled).toBe(true)
  })

  it('finds a product by SKU and names one that is not live', async () => {
    const gone = '77777777-7777-4777-8777-777777777777'
    await open('ProductGrid', 'source', { source: { kind: 'manual', productIds: [gone, P[0]] } })
    expect($(`[data-chosen-product="${gone}"]`).textContent).toContain('Not live or deleted')
    await type($('input[type="search"]'), 'fl-2')
    expect([...host.querySelectorAll('[data-product-option]')].map((el) => el.getAttribute('data-product-option'))).toEqual([P[1]])
  })

  it('takes one category for a product grid and one product for a specification table', async () => {
    await open('ProductGrid', 'source')
    await choose($('[data-kind-select]'), 'category')
    expect(current.source).toEqual({ kind: 'all' })
    expect($('[data-choice-select]').textContent).toContain('Lighting / Indoor')
    await choose($('[data-choice-select]'), C[1])
    expect(current.source).toEqual({ kind: 'category', categoryId: C[1] })

    await act(async () => root.unmount())
    root = createRoot(host)
    await open('SpecTable', 'source')
    expect([...$<HTMLSelectElement>('[data-kind-select]').options].map((o) => o.value)).toEqual(['current_product', 'product'])
    await choose($('[data-kind-select]'), 'product')
    await choose($('[data-choice-select]'), P[2])
    expect(current.source).toEqual({ kind: 'product', productId: P[2] })
  })

  it('picks the related products', async () => {
    await open('RelatedProducts', 'productIds')
    await press($(`[data-product-option="${P[2]}"]`))
    expect(current.productIds).toEqual([P[2]])
    await press($(`[data-product-option="${P[2]}"]`))
    expect(current.productIds).toEqual([])
  })

  it('names a category card after its category until the merchant words it', async () => {
    await open('CategoryGrid', 'items')
    await press($('[data-list-action="add"]'))
    await press($('[data-list-action="add"]'))
    expect((current.items as { categoryId: string; name: string }[]).map((i) => [i.categoryId, i.name])).toEqual([
      [C[0], 'Outdoor'],
      [C[1], 'Indoor'],
    ])
    await choose($('[data-choice-select]'), C[1])
    expect((current.items as { name: string }[])[0]?.name).toBe('Indoor')
    const name = [...host.querySelectorAll<HTMLInputElement>('input[type="text"]')].find((i) => i.value === 'Indoor') as HTMLInputElement
    await type(name, 'Our indoor range')
    await choose($('[data-choice-select]'), C[0])
    expect((current.items as { categoryId: string; name: string }[])[0]).toMatchObject({ categoryId: C[0], name: 'Our indoor range' })
  })

  it('offers products by name where a button leads to one', async () => {
    await open('CtaBanner', 'action')
    await choose($('select'), 'product')
    await choose($('[data-choice-select]'), P[1])
    expect(current.action).toEqual({ label: 'Contact us', link: { kind: 'product', productId: P[1] } })
  })

  it('says so while the lists are not there, and changes nothing', async () => {
    const field = fieldsForBlock(defOf('ProductGrid'), 'en').source as unknown as AnyField
    const Render = field.render as unknown as (p: Record<string, unknown>) => ReactElement
    await act(async () =>
      root.render(
        h(Render, { field, name: 'source', id: 'x', value: { kind: 'manual', productIds: [P[0]] }, onChange: (next: unknown) => refused.push(next) }),
      ),
    )
    expect(host.textContent).toContain('not loaded yet')
  })
})

describe('the other shapes', () => {
  it('edits words in a list', async () => {
    await open('Purchase', 'paymentMethods')
    await type($('input'), 'Letter of credit')
    expect(current.paymentMethods).toEqual(['Letter of credit', 'T/T Bank transfer'])
    await press($('[data-list-action="remove"]'))
    expect(current.paymentMethods).toEqual(['T/T Bank transfer'])
  })

  it('edits the cells of a data table, a new row as wide as the last', async () => {
    await open('DataTable', 'rows', { rows: [['Voltage', '220 V', 'AC']] })
    await press([...host.querySelectorAll<HTMLButtonElement>('[data-list-action="add"]')].at(-1) as HTMLButtonElement)
    expect(current.rows).toEqual([
      ['Voltage', '220 V', 'AC'],
      ['', '', ''],
    ])
    await type(host.querySelectorAll('input')[3] as HTMLInputElement, 'Warranty')
    expect((current.rows as string[][])[1]).toEqual(['Warranty', '', ''])
  })

  it('edits price tiers but starts no plan that needs a confirmed price', async () => {
    await open('Pricing', 'plan')
    expect([...$<HTMLSelectElement>('[data-kind-select]').options].map((o) => o.value)).toEqual(['tiers'])
    await type($('input[type="text"]'), 'Distributor')
    expect(current.plan).toEqual({ kind: 'tiers', tiers: [{ name: 'Distributor', features: [] }] })
  })

  it('locks a value that holds a confirmed fact', async () => {
    const plan = { kind: 'ladder', rows: [{ quantityLabel: '100+', price: { $fact: FACT } }] }
    await open('Pricing', 'plan', { plan })
    expect($('[data-facts-locked]')).not.toBeNull()
    expect(host.textContent).toContain('$120')
    for (const control of host.querySelectorAll<HTMLInputElement>('input, select, button')) expect(control.disabled).toBe(true)
  })

  it('takes a video by its link, and keeps a half-typed one off the page', async () => {
    await open('Video', 'video')
    await type($('input'), 'https://www.youtube.com/wat')
    expect(current.video).toBeNull()
    expect($('[role="alert"]')).toBeNull()
    await act(async () => $('input').dispatchEvent(new FocusEvent('focusout', { bubbles: true })))
    expect($('[role="alert"]')).not.toBeNull()
    await type($('input'), 'https://youtu.be/abcdefghijk?t=3')
    expect(current.video).toEqual({ provider: 'youtube', videoId: 'abcdefghijk' })
    await type($('input'), '')
    expect(current.video).toBeNull()

    expect(videoFromLink('https://www.youtube.com/watch?v=abcdefghijk&list=x')?.videoId).toBe('abcdefghijk')
    expect(videoFromLink('https://vimeo.com/123456789')).toEqual({ provider: 'vimeo', videoId: '123456789' })
    for (const other of ['', 'abcdefghijk', 'https://example.com/watch?v=abcdefghijk', 'https://youtube.com.evil.example/embed/abcdefghijk'])
      expect(videoFromLink(other), other).toBeNull()
  })

  it('never writes words over a picture, a link or a number inside a list', async () => {
    await open('DownloadList', 'items', { items: [{ title: 'Datasheet', fileType: 'PDF', link: { kind: 'inquiry' } }] })
    expect($('[id="x_items-0-link-kind"]')).not.toBeNull()
    await choose($('[id="x_items-0-link-kind"]'), 'url')
    expect((current.items as { link: unknown }[])[0]?.link).toEqual({ kind: 'url', href: 'https://example.com', newTab: false })

    await act(async () => root.unmount())
    root = createRoot(host)
    await open('OemProcess', 'steps')
    await type($('input[type="number"]'), '3')
    expect((current.steps as { stepNumber: unknown }[])[0]?.stepNumber).toBe(3)
  })
})
