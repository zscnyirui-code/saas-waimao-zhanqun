// @vitest-environment happy-dom
// A page that is refused because a confirmed fact inside a list was touched says so in plain words, in the easy editor, the
// advanced one and the one for phones, in both languages: which section, which field, and that it is a confirmed fact.
// Real save on migrated tables (PGlite), so it does not matter where the words are made. The editor is opened with a page in which
// the fact was replaced already, as another tab, an undo or an old version could leave it; no editor lets a person do that.
// For the implementer: the words stand in role="alert" or role="status" (data-save-problem is one). In the easy editor the section
// has the name it has in the library, in the other two the name of the registry, as for a text that is too long.
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import type { PageData } from '@platform/sitespec'
import { act } from 'react'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const env = vi.hoisted(() => ({ session: { tenantId: '', userId: '' }, getDb: vi.fn(), propose: vi.fn(), publish: vi.fn(), ui: 'en' }))
vi.mock('@/server/db', () => ({ getDb: env.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => env.session, requireSession: async () => env.session }))
vi.mock('@/server/ai-proposer', async (original) => ({ ...(await original<object>()), proposeEditorAiEdit: env.propose }))
vi.mock('next-intl/server', () => ({ getLocale: async () => env.ui, getTranslations: async () => (key: string) => key }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }) }))
vi.mock('@/app/editor/publish-action', () => ({ publishReleaseAction: env.publish }))

import { propLabel } from '@/editor/puck-config'
import { sectionName } from '@/editor/section-catalog'
import { asPlatform, closeDb, eventually, openDb, openShop, serveRoutes } from './c3-pr2299-review1-shop.ts'
import { click, closeEditor, loadParts, settle, store, typeInto } from './c3-pr2299-window.ts'
import { BLOCK, blockWith, type Entry, entry, FACT_LISTS, type FactList } from './w2-facts-kit.ts'
import { type FactShop, factShop } from './w2-facts-shop.ts'
import { cursor, defOf, type Field, insert, type Lang } from './w2-limits-kit.ts'

const listOf = (name: string) => FACT_LISTS.find((list) => list.name === name) as FactList
const STRIP = listOf('FeatureStrip.items')
const TABS = listOf('Tabs.items')
const CASES = listOf('CaseStudies.items')
const VIEWS = {
  easy: { view: 'easy', width: 1440 },
  advanced: { view: 'advanced', width: 1440 },
  phone: { view: 'easy', width: 390 },
} as const
type View = keyof typeof VIEWS
const BUTTONS = { en: { save: 'Save draft', preview: 'Preview', publish: 'Publish' }, 'zh-CN': { save: '保存草稿', preview: '预览', publish: '发布' } } as const
const FACT_SAID = { en: /confirmed fact/i, 'zh-CN': /已确认.{0,3}事实/ } as const
/** What only the people who build the editor know */
const INTERNAL = new RegExp(`${BLOCK}|\\$fact|[0-9a-f]{8}-[0-9a-f]{4}-|must stay bound|fact binding|\\bpropert(y|ies)\\b|validation_failed|/content|props`, 'i')

beforeAll(async () => {
  env.getDb.mockResolvedValue(await openDb())
  await loadParts()
}, 120_000)
afterAll(closeDb)
beforeEach(async () => {
  env.publish.mockReset()
  await serveRoutes()
})
afterEach(async () => {
  await closeEditor()
  vi.unstubAllGlobals()
})

let count = 0
const shopWith = async (list: FactList): Promise<FactShop> => {
  const shop = await factShop(`refused-${++count}`, ['Lit for 50 years', 'Made since 1987'] as const, ([one, two]) => [
    { type: 'Heading', props: { ...structuredClone(defOf('Heading').defaults as object), text: 'Lamps', id: 'top' } },
    blockWith(list, [entry(list, 'Amber', one), entry(list, 'Birch', two), entry(list, 'Cedar')]),
  ])
  env.session = shop.owner
  return shop
}
const draft = async (shop: FactShop) => {
  const [row] = await asPlatform<{ version: number; page: PageData }>(
    "SELECT draft_version AS version, draft_data #> '{locales,en}' AS page FROM page WHERE id = $1",
    [shop.pageId],
  )
  if (!row) throw new Error('no page')
  return row
}
/** The stored page with words where the first fact of the list stood */
const tampered = (page: PageData, list: FactList) => {
  const next = structuredClone(page)
  const props = (next.content[1] as unknown as { props: Record<string, Entry[]> }).props
  const field = list.factFields[0] as string
  props[list.key] = (props[list.key] as Entry[]).map((one, n) => (n === 0 ? { ...one, [field]: entry(list, 'Typed')[field] } : one))
  return next
}
async function openTampered(list: FactList, view: View, lang: Lang) {
  env.ui = lang
  const shop = await shopWith(list)
  const before = await draft(shop)
  await openShop(shop, { page: tampered(before.page, list), ...VIEWS[view], locale: lang, props: { uiLocale: lang } as never })
  return { shop, before }
}
/** An edit of the heading above the list */
async function edit(view: View) {
  if (view === 'phone') {
    await click(document.querySelector('[aria-controls="edit-top"]'))
    const field = document.querySelector('#f-top-text') as Field
    await cursor(field, 'all')
    await insert(field, 'Lamps for streets')
    return
  }
  const data = structuredClone(store().state.data.content[0]) as { props: Record<string, unknown> }
  data.props.text = 'Lamps for streets'
  await act(async () => store().dispatch({ type: 'replace', destinationIndex: 0, destinationZone: 'root:default-zone', data }))
}
const button = (words: string) => [...document.querySelectorAll('button')].find((one) => one.textContent?.trim() === words)
/** What is said about a fact, wherever the editor says what went wrong */
const told = (lang: Lang) =>
  [...document.querySelectorAll('[role="alert"], [role="status"], [data-save-problem]')]
    .map((one) => one.textContent ?? '')
    .filter((words) => FACT_SAID[lang].test(words))
    .join('\n')
const shown = () =>
  [
    ...document.querySelectorAll('[role="alert"], [role="status"], [data-save-problem], [data-autosave-status], [data-sonner-toast], dialog, [role="dialog"]'),
  ].map((one) => one.textContent ?? '')
const nameIn = (list: FactList, view: View, lang: Lang) =>
  view === 'easy' ? sectionName(list.def.type, lang) : (FULL_BLOCK_REGISTRY.get(list.def.type)?.label[lang] as string)
function expectPlainWords(list: FactList, view: View, lang: Lang) {
  const said = told(lang)
  expect(said, `said: ${shown().filter(Boolean).join(' | ')}`).toMatch(FACT_SAID[lang])
  expect(said).toContain(nameIn(list, view, lang))
  expect(said).toContain(propLabel(list.factFields[0] as string, lang))
  expect(shown().filter((words) => INTERNAL.test(words))).toEqual([])
}
/** Until the server has answered and the editor has said something about it */
const answered = async (lang: Lang) => {
  await eventually(() => shown().some((words) => INTERNAL.test(words) || FACT_SAID[lang].test(words)), 'a word about the fact', 2_500).catch(() => {})
  await settle(100)
}

describe.each(['en', 'zh-CN'] as const)('%s', (lang) => {
  it.each(Object.keys(VIEWS) as View[])('the %s editor: Save draft says which fact stands in the way, and the draft is kept', async (view) => {
    const { shop, before } = await openTampered(STRIP, view, lang)
    await edit(view)
    await click(button(BUTTONS[lang].save))
    await answered(lang)
    expectPlainWords(STRIP, view, lang)
    expect(await draft(shop)).toEqual(before)
  })

  it.each(['easy', 'advanced', 'phone'] as const)('the %s editor: the save that runs by itself says it too, for a formatted text', async (view) => {
    const { shop, before } = await openTampered(TABS, view, lang)
    await edit(view)
    await settle(2_300)
    await answered(lang)
    expectPlainWords(TABS, view, lang)
    expect(await draft(shop)).toEqual(before)
  })

  it.each(['preview', 'publish'] as const)('the easy editor: %s says it too', async (which) => {
    const { shop, before } = await openTampered(STRIP, 'easy', lang)
    await edit('easy')
    await click(button(BUTTONS[lang][which]))
    await answered(lang)
    expect(env.publish).not.toHaveBeenCalled()
    expectPlainWords(STRIP, 'easy', lang)
    expect(await draft(shop)).toEqual(before)
  })

  it('a publish that the server refuses for a fact says it in the same words', async () => {
    env.ui = lang
    const shop = await shopWith(STRIP)
    const { page } = await draft(shop)
    const { preflightEditorPublish } = await import('@/server/editor-publish')
    env.publish.mockImplementation(async () => {
      const answer = await preflightEditorPublish(shop.owner, tampered(page, STRIP), 'en')
      return { code: 'validation_failed', ...answer }
    })
    await openShop(shop, { ...VIEWS.advanced, page: tampered(page, STRIP), locale: lang, props: { uiLocale: lang } as never })
    await click(button(BUTTONS[lang].publish))
    await answered(lang)
    expectPlainWords(STRIP, 'advanced', lang)
  })

  it('an AI edit that would touch a fact is refused in plain words', async () => {
    env.ui = lang
    const shop = await shopWith(STRIP)
    const before = await draft(shop)
    env.propose.mockResolvedValue({
      ok: true,
      mode: 'sandbox',
      fallbackReason: 'missing_key',
      proposal: { ops: [{ op: 'replace', path: '/content/1/props/items/0/text', value: 'Lit for ever' }], summary: 'Done' },
    })
    await openShop(shop, { ...VIEWS.advanced, locale: lang, props: { uiLocale: lang } as never })
    await typeInto(document.querySelector('#ai-instruction') as HTMLInputElement, 'Make it better')
    await act(async () =>
      document
        .querySelector('#ai-instruction')
        ?.closest('form')
        ?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })),
    )
    await answered(lang)
    expectPlainWords(STRIP, 'advanced', lang)
    expect(await draft(shop)).toEqual(before)
  })
})

it('a field without a label in the editor is not called by its key: the results of a case, in Chinese', async () => {
  await openTampered(CASES, 'easy', 'zh-CN')
  await edit('easy')
  await click(button(BUTTONS['zh-CN'].save))
  await answered('zh-CN')
  expect(told('zh-CN')).toContain(sectionName('CaseStudies', 'zh-CN'))
  expect(told('zh-CN')).not.toMatch(/results|items/i)
  expect(shown().filter((words) => INTERNAL.test(words))).toEqual([])
})

it('a good change beside the fact is saved, and nothing is said about facts', async () => {
  const shop = await shopWith(STRIP)
  env.ui = 'en'
  const before = await draft(shop)
  await openShop(shop, { ...VIEWS.easy, props: { uiLocale: 'en' } as never })
  const data = structuredClone(store().state.data.content[1]) as unknown as { props: { items: Entry[] } }
  data.props.items = [...data.props.items].reverse().map((one, n) => ({ ...one, title: `Said anew ${n}` }))
  await act(async () => store().dispatch({ type: 'replace', destinationIndex: 1, destinationZone: 'root:default-zone', data }))
  await click(button(BUTTONS.en.save))
  await eventually(async () => (await draft(shop)).version > before.version, 'the save').catch(() => {})
  expect(shown().filter((words) => /fact/i.test(words))).toEqual([])
  expect((await draft(shop)).page.content[1]).toEqual(data)
})
