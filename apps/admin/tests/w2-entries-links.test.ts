// @vitest-environment happy-dom
// A link inside an entry of a list, as w2-entries-lists.test.ts has it for the lists; then numbers, formatted text and phones.
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { fromPuckData } from '@/editor/puck-data'
import { sectionName } from '@/editor/section-catalog'
import { click, closeEditor, content, loadParts, openEditor, select, settle, until } from './c3-pr2299-window.ts'
import { HISTORY, HREF, links, lists, only, open, press, SAVE, toldInChinese, undo, withLines, withLink, write } from './w2-entries-hands.ts'
import {
  at,
  choose,
  exampleWith,
  FACT,
  FACT_WORDS,
  INNER_LINKS,
  INNER_LISTS,
  LANGS,
  linkKinds,
  nameOf,
  put,
  readable,
  refused,
  setting,
  stored,
  typeNumber,
  UUID,
} from './w2-entries-kit.ts'
import { ADDRESS, cursor, defOf, type Field, fieldsIn, fieldWith, insert, type Props, panel, propsOf } from './w2-limits-kit.ts'

const { save } = vi.hoisted(() => ({ save: vi.fn() }))
// two of the thirty starter photos: each picture of each entry draws them all again after every key
vi.mock('@platform/renderer/example-content', async (original) => {
  const real = await original<typeof import('@platform/renderer/example-content')>()
  return { ...real, STARTER_CC0_MEDIA: real.STARTER_CC0_MEDIA.slice(0, 2) }
})
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }) }))
vi.mock('@/app/editor/actions', () => ({ saveDraftAction: save, previewAction: vi.fn(), publishAction: vi.fn() }))
vi.mock('@/app/editor/preview-actions', () => ({ draftStateAction: async () => 'other', previewSiteAction: vi.fn() }))
vi.mock('@/app/editor/theme-panel', () => ({ ThemePanel: () => null }))
vi.mock('@/app/editor/ai-panel', () => ({ AiPanel: () => null }))
vi.mock('@/app/editor/catalog-choices-action', () => ({ loadCatalogChoicesAction: async () => null }))
vi.mock('@/app/editor/canvas-site-action', () => ({ canvasSiteAction: async () => null }))
vi.mock('@/app/editor/photo-actions', () => ({ editorPhotosAction: async () => [] }))
vi.mock('@/app/editor/saved-combinations-action', () => ({ listCombinationsAction: async () => ({ ok: true, combinations: [] }) }))
vi.mock('@/app/editor/lifecycle-actions', () => ({
  acquireLockAction: async () => ({ ok: true, acquired: true, holderUserId: 'u', holderName: 'Me', expiresAt: '2099-01-01T00:00:00Z' }),
  releaseLockAction: async () => ({ ok: true }),
  renewLockAction: async () => ({ ok: true }),
  lockStatusAction: async () => ({ ok: true, status: { locked: false } }),
  listPagesAction: async () => ({ ok: true, pages: [] }),
  versionHistoryAction: async () => ({ ok: true, versions: [] }),
}))

beforeAll(loadParts, 60_000)
beforeEach(() => {
  let version = 7
  save.mockReset().mockImplementation(async (_page: string, _locale: string, _base: number, data: unknown) => {
    const answer = fromPuckData(JSON.parse(JSON.stringify(data)), FULL_BLOCK_REGISTRY)
    return answer.ok ? { ok: true, draftVersion: ++version } : answer
  })
  vi.stubGlobal('fetch', async () => Response.json({ siteId: 's', themeId: 'lighting-industrial', overrides: {}, updatedAt: 't', canEdit: true }))
})
afterEach(async () => {
  await closeEditor()
  vi.unstubAllGlobals()
})

it('finds the inner links that were hit', () => {
  const blocks = links.map(([name]) => name.split('.')[0])
  for (const type of ['Breadcrumb', 'DownloadList', 'ArticleList', 'CaseStudies', 'Catalog', 'OverlayPanel', 'UtilityMessage']) expect(blocks).toContain(type)
})

// ---------------------------------------------------------------- links

describe.each(links)('%s', (_name, field) => {
  const { def, required } = field
  const kinds = (top: string) => linkKinds(top)[0]

  it('every kind of target can be chosen, edited, undone and redone, and nothing else changes', async () => {
    const { props, place, top } = withLink(field, { kind: 'url', href: HREF })
    await open(def, props)
    expect(linkKinds(top)).toHaveLength(2)
    expect(kinds(top)?.value).toBe('url')
    expect(nameOf(kinds(top) as Element)).not.toBe('')
    await write(fieldWith(HREF, setting(top)), `${ADDRESS}typed`)
    only(def, props, place, { kind: 'url', href: `${ADDRESS}typed` })
    await click([...setting(top).querySelectorAll('input[type="checkbox"]')].find((one) => /new tab/i.test(nameOf(one))))
    only(def, props, place, { kind: 'url', href: `${ADDRESS}typed`, newTab: true })
    await settle(HISTORY)
    await choose(kinds(top), 'inquiry')
    only(def, props, place, { kind: 'inquiry' })
    await undo('back')
    only(def, props, place, { kind: 'url', href: `${ADDRESS}typed`, newTab: true })
    expect(kinds(top)?.value).toBe('url')
    await undo('forward')
    only(def, props, place, { kind: 'inquiry' })
    expect(kinds(top)?.value).toBe('inquiry')
    for (const [kind, id] of [
      ['page', 'pageId'],
      ['product', 'productId'],
      ['category', 'categoryId'],
    ] as const) {
      await choose(kinds(top), kind)
      const start = (at(stored(), place) as Record<string, string>)[id] as string
      only(def, props, place, { kind, [id]: start })
      await write(fieldsIn(kinds(top)?.closest('label')?.parentElement as HTMLElement).find((box) => box.value === start) as Field, UUID)
      only(def, props, place, { kind, [id]: UUID })
    }
    await choose(kinds(top), 'inquiry')
    only(def, props, place, { kind: 'inquiry' })
    await choose(kinds(top), 'url')
    expect(refused(def, stored())).toEqual([])
  })

  it(required ? 'cannot be taken away, as the schema asks for it' : 'can be taken away, and set again', async () => {
    const { props, place, top } = withLink(field, { kind: 'inquiry' })
    await open(def, props)
    const none = [...(kinds(top)?.options ?? [])].filter((option) => option.value === '')
    expect(none).toHaveLength(required ? 0 : 1)
    if (required) return
    await choose(kinds(top), '')
    only(def, props, place, undefined)
    expect(kinds(top)?.value).toBe('')
    await choose(kinds(top), 'inquiry')
    only(def, props, place, { kind: 'inquiry' })
  })

  it('a text, nothing, null, an unknown kind or a list in place of the link: shown, left alone, and put right by the merchant', async () => {
    const odd = ['Old words', undefined, null, { kind: 'old-kind', ref: 'x' }, ['Old words']]
    const all = odd.map((one) => withLink(field, one).props)
    const { place, top } = withLink(field, null)
    await open(def, all)
    const before = JSON.stringify(content())
    for (const [n, one] of odd.entries()) {
      await select(n)
      const said = await readable(top)
      for (const old of ['Old words', 'old-kind']) if (JSON.stringify(one)?.includes(old)) expect(said).toContain(old)
    }
    await settle(300)
    expect(JSON.stringify(content())).toBe(before)
    for (const n of odd.keys()) {
      await select(n)
      await choose(kinds(top), 'page')
      await choose(kinds(top), 'inquiry')
      only(def, all[n] as Props, place, { kind: 'inquiry' }, n)
    }
    await press('Save draft')
    await settle(200)
    expect(await save.mock.results.at(-1)?.value).toMatchObject({ ok: true })
  })

  it('an address that is too long stops the save, and the message leads there', async () => {
    const long = ADDRESS.padEnd(2001, 'v')
    const { props } = withLink(field, { kind: 'url', href: long })
    await open(def, props)
    await select(null)
    await press(SAVE.en)
    await settle(200)
    const told = document.querySelector('[data-save-problem]')
    expect(told?.textContent).toContain(sectionName(def.type, 'en'))
    expect(told?.textContent).toMatch(/\bLink\b/i)
    expect(told?.textContent).not.toMatch(/\bhref\b/)
    await click(told?.querySelector('button'))
    await until(() => (document.activeElement as Field).value === long, 'the way to the text', 1_500)
    expect(panel().contains(document.activeElement)).toBe(true)
  })
})

it('zh-CN: an address that is too long is named as the link of its entry', { timeout: 60_000 }, async () => {
  const link = (href: string) => ({ kind: 'url', href })
  const all = links.map(([, field]) => [field, withLink(field, link(ADDRESS.padEnd(2001, 'v'))).props, withLink(field, link(HREF)).props] as const)
  await toldInChinese(all, (told) => expect(told).toContain('链接'))
})

// ---------------------------------------------------------------- numbers, yes/no and formatted text

it.each([
  ['OemProcess', 'steps', 'stepNumber', 7],
  ['Catalog', 'reviews', 'rating', 4],
] as const)('%s: the number of an entry is shown and stays a number', async (type, key, name, number) => {
  const def = defOf(type)
  const { props, entry } = exampleWith(def, key, name)
  const made = put(props, [...entry, name], number)
  await open(def, made)
  expect(await readable(key)).toMatch(new RegExp(`(^|\\D)${number}(\\D|$)`, 'm'))
  const box = [...setting(key).querySelectorAll<HTMLInputElement>('input[type="number"]')].find((one) => one.value === String(number))
  if (box) {
    await typeNumber(box, '3')
    only(def, made, [...entry, name], 3)
    // emptied on the way to another number: never a text, and never lost for good
    await typeNumber(box, '')
    expect(typeof at(stored(), [...entry, name])).not.toBe('string')
  } else expect(fieldsIn(setting(key)).filter((one) => one.value === '')).toEqual([])
})

it.each(['3', null, undefined, 'many'] as const)('an odd number (%s) is left alone until the merchant acts', async (odd) => {
  const def = defOf('OemProcess')
  const { props, entry } = exampleWith(def, 'steps', 'stepNumber')
  await open(def, put(props, [...entry, 'stepNumber'], odd))
  const before = JSON.stringify(stored())
  const said = await readable('steps')
  if (odd) expect(said).toContain(odd)
  await settle(400)
  expect(JSON.stringify(stored())).toBe(before)
})

describe.each([
  ['Faq', 'answer'],
  ['Accordion', 'body'],
  ['Tabs', 'content'],
] as const)('%s', (type, name) => {
  const def = defOf(type)
  const rich = (last: object) => ({
    blocks: [
      { type: 'p', children: [{ text: 'Ask for ' }, { text: 'the list', bold: true }, { text: ' here', link: { kind: 'inquiry' } }] },
      { type: 'ul', items: [[{ text: 'Point one' }], [last]] },
    ],
  })
  it.each([
    ['formatting', { text: 'Point two', italic: true }, ['"bold":true', '"italic":true', '"kind":"inquiry"', 'Point one']],
    ['a confirmed fact', { $fact: FACT }, [FACT, '"bold":true', 'Point one']],
  ] as const)('a text with %s in an entry is not flattened by typing one letter', async (_what, last, kept) => {
    const { props, entry } = exampleWith(def, 'items', name)
    const made = put(props, [...entry, name], rich(last))
    expect(refused(def, made)).toEqual([])
    await open(def, made)
    const said = await readable('items')
    for (const one of ['Ask for', 'the list', 'Point one']) expect(said).toContain(one)
    if ('$fact' in last) expect(said).toContain(FACT_WORDS)
    const count = fieldsIn(setting('items')).length
    for (let n = 0; n < count; n++) {
      const box = fieldsIn(setting('items'))[n]
      if (!box) break
      await cursor(box, 'end')
      await insert(box, 'z')
      for (const one of kept) expect(JSON.stringify(at(stored(), [...entry, name]))).toContain(one)
    }
  })
})

// ---------------------------------------------------------------- phones

it.each(LANGS)('the editor for phones leaves inner lists and links as they are, good or damaged (%s)', async (lang) => {
  const all = [...INNER_LISTS, ...INNER_LINKS].filter((field) => !field.list.startsWith('plan'))
  const good = all.map((field) => exampleWith(field.def, field.list, field.key).props)
  const blocks = all.map((field, n) => ({ type: field.def.type, props: { ...structuredClone(good[n]), id: `s${n}` } }))
  const first = { type: 'Heading', props: { ...structuredClone(defOf('Heading').defaults as object), text: 'Lamps', id: 'top' } }
  await openEditor({ page: { root: { props: { title: 'Home' } }, content: [first, ...blocks] }, locale: lang, width: 390, props: { uiLocale: lang } })
  for (const { props } of [first, ...blocks]) await click(document.querySelector(`[aria-controls="edit-${props.id}"]`))
  await click(document.querySelector('[aria-controls="edit-top"]'))
  await write(document.querySelector('#f-top-text') as Field, 'Lamps for streets')
  await press(SAVE[lang])
  await settle(200)
  expect(await save.mock.results.at(-1)?.value).toMatchObject({ ok: true })
  const sent = save.mock.lastCall?.[3].content
  expect(propsOf('top', sent).text).toBe('Lamps for streets')
  for (const [n, props] of good.entries()) expect(propsOf(`s${n}`, sent)).toEqual({ ...JSON.parse(JSON.stringify(props)), id: `s${n}` })
})

it('the editor for phones opens a damaged page and does not change the damaged values', async () => {
  const [, list] = lists[0] as (typeof lists)[number]
  const [, link] = links[0] as (typeof links)[number]
  const blocks = [withLines(list, 'Old words'), withLink(link, 'Old words')].map(({ props }, n) => ({
    type: [list, link][n]?.def.type,
    props: { ...props, id: `s${n}` },
  }))
  await openEditor({ page: { root: { props: { title: 'Home' } }, content: blocks }, width: 390 })
  for (const { props } of blocks) {
    await click(document.querySelector(`[aria-controls="edit-${props.id}"]`))
    expect(document.querySelector(`#edit-${props.id}`)).not.toBeNull()
  }
  await settle(2_300)
  expect(save).not.toHaveBeenCalled()
})
