// @vitest-environment happy-dom
// "Save draft" was refused, because a confirmed fact in a list had been swapped. Once the merchant has undone it and a save
// succeeds, by itself or by hand, nothing may say any longer that it failed: in the easy editor, the advanced one and the one for
// phones. Until then the refusal stays, and a message about something else is not taken away with it.
// Real save on migrated tables (PGlite), real editor. "Said" is what stands in an alert, in the line of the autosave or in a toast.
import { MESSAGES } from '@platform/i18n'
import type { PageData } from '@platform/sitespec'
import { act } from 'react'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const env = vi.hoisted(() => ({ session: { tenantId: '', userId: '' }, getDb: vi.fn(), ui: 'en' }))
vi.mock('@/server/db', () => ({ getDb: env.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => env.session, requireSession: async () => env.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => env.ui, getTranslations: async () => (key: string) => key }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }) }))
vi.mock('@/app/editor/publish-action', () => ({ publishReleaseAction: vi.fn() }))

import { asPlatform, closeDb, eventually, openDb, openShop, serveRoutes } from './c3-pr2299-review1-shop.ts'
import { type Block, click, closeEditor, content, dispatch, loadParts, ROOT_ZONE, settle, store } from './c3-pr2299-window.ts'
import { HISTORY } from './w2-entries-hands.ts'
import { blockWith, type Entry, entry, FACT_LISTS, type FactList } from './w2-facts-kit.ts'
import { type FactShop, factShop } from './w2-facts-shop.ts'
import { defOf, type Lang } from './w2-limits-kit.ts'

const STRIP = FACT_LISTS.find((list) => list.name === 'FeatureStrip.items') as FactList
const FIELD = STRIP.factFields[0] as string
const VIEWS = {
  easy: { view: 'easy', width: 1440 },
  advanced: { view: 'advanced', width: 1440 },
  phone: { view: 'easy', width: 390 },
} as const
type View = keyof typeof VIEWS
const ALL = Object.keys(VIEWS) as View[]
const SAVE = { en: 'Save draft', 'zh-CN': '保存草稿' } as const
/** The refusal in any of its words: the sentence about the fact, or that the save failed */
const REFUSAL = { en: /confirmed fact|save failed|autosave failed|could not be saved/i, 'zh-CN': /已确认.{0,3}事实|保存失败|无法保存|未能保存/ } as const
const FACT = { en: /confirmed fact/i, 'zh-CN': /已确认.{0,3}事实/ } as const
/** A message about something else, which stands in the editor from the moment it is opened */
const OTHER = 'The earlier version had one more picture'

beforeAll(async () => {
  env.getDb.mockResolvedValue(await openDb())
  await loadParts()
}, 120_000)
afterAll(closeDb)
beforeEach(serveRoutes)
afterEach(async () => {
  await closeEditor()
  window.sessionStorage.clear()
  vi.unstubAllGlobals()
})

const draft = async (shop: FactShop) => {
  const [row] = await asPlatform<{ version: number; page: PageData }>(
    "SELECT draft_version AS version, draft_data #> '{locales,en}' AS page FROM page WHERE id = $1",
    [shop.pageId],
  )
  if (!row) throw new Error('no page')
  return row
}
const alerts = () =>
  [...document.querySelectorAll('[role="alert"], [data-save-problem], [data-autosave-status], [data-sonner-toast]')]
    .filter((one) => !one.closest('dialog:not([open])'))
    .map((one) => one.textContent?.trim() ?? '')
    .filter(Boolean)
const refusals = (lang: Lang) => alerts().filter((words) => REFUSAL[lang].test(words))
const button = (words: string) => [...document.querySelectorAll('button')].find((one) => one.textContent?.trim() === words)
const put = (index: number, data: unknown) => dispatch({ type: 'replace', destinationIndex: index, destinationZone: ROOT_ZONE, data })
const heading = (text: string) => {
  const block = structuredClone(content()[0]) as Block
  block.props.text = text
  return put(0, block)
}
/** Until the draft has this heading */
const storedHeading = (shop: FactShop, text: string) =>
  eventually(async () => (((await draft(shop)).page.content[0] as unknown as Block).props.text as string) === text, 'the save', 6_000)

/** An editor for phones has no list and no Undo: what is done to the list there is done in the other editor, one button away */
const switchTo = async (to: 'switchToVisual' | 'switchToSimple', lang: Lang) => {
  await click(button((MESSAGES[lang].editor as unknown as Record<string, string>)[to] as string))
  await settle(200)
}

let count = 0
/** The editor, a first save behind it, then a save refused because the two facts of the list were swapped */
async function refusedSave(view: View, lang: Lang, { other = false } = {}) {
  env.ui = lang
  const shop = await factShop(`clears-${++count}`, ['Lit for 50 years', 'Made since 1987'] as const, ([one, two]) => [
    { type: 'Heading', props: { ...structuredClone(defOf('Heading').defaults as object), text: 'Lamps', id: 'top' } },
    blockWith(STRIP, [entry(STRIP, 'Amber', one), entry(STRIP, 'Birch', two), entry(STRIP, 'Cedar')]),
  ])
  env.session = shop.owner
  if (other) window.sessionStorage.setItem(`editor.restore-hint:${shop.pageId}`, OTHER)
  await openShop(shop, { ...VIEWS[view], locale: lang, props: { uiLocale: lang } as never })
  if (view === 'phone') await switchTo('switchToVisual', lang)
  await heading('Lamps for streets')
  await click(button(SAVE[lang]))
  await storedHeading(shop, 'Lamps for streets')
  await settle(HISTORY)
  expect(refusals(lang)).toEqual([])
  const good = structuredClone(content()[1]) as Block
  const before = await draft(shop)

  const swapped = structuredClone(good)
  const [a, b, c] = swapped.props.items as [Entry, Entry, Entry]
  swapped.props.items = [{ ...a, [FIELD]: b[FIELD] }, { ...b, [FIELD]: a[FIELD] }, c]
  await put(1, swapped)
  await settle(HISTORY)
  if (view === 'phone') await switchTo('switchToSimple', lang)
  await click(button(SAVE[lang]))
  await eventually(() => refusals(lang).some((words) => FACT[lang].test(words)), 'the refusal')
  expect(await draft(shop)).toEqual(before)

  const undo = async () => {
    if (view === 'phone') {
      await switchTo('switchToVisual', lang)
      await put(1, good)
      await settle()
      await switchTo('switchToSimple', lang)
      return
    }
    await act(async () => store().history.back())
    await settle()
    expect(content()[1]).toEqual(good)
  }
  return { shop, before, undo }
}
/** Until the save that runs by itself has stored a new version */
const savedByItself = async (shop: FactShop, version: number) => {
  await eventually(async () => (await draft(shop)).version > version, 'the save that runs by itself', 6_000)
  await settle(200)
}

describe.each([
  ['easy', 'en'],
  ['advanced', 'en'],
  ['phone', 'en'],
  ['advanced', 'zh-CN'],
] as const)('the %s editor (%s)', (view, lang) => {
  it('the refusal goes when it was undone and the save that runs by itself succeeds', async () => {
    const { shop, before, undo } = await refusedSave(view, lang)
    await undo()
    await savedByItself(shop, before.version)
    expect((await draft(shop)).page).toEqual(before.page)
    expect(refusals(lang)).toEqual([])
  })
})

it.each(ALL)('the %s editor: the refusal goes when it was undone and Save draft is pressed at once', async (view) => {
  const { shop, before, undo } = await refusedSave(view, 'en')
  await undo()
  await click(button(SAVE.en))
  await settle(600)
  expect((await draft(shop)).page).toEqual(before.page)
  expect(refusals('en')).toEqual([])
  // and nothing brings it back
  await settle(2_500)
  expect(refusals('en')).toEqual([])
})

it.each(ALL)('the %s editor: the refusal stays while the page is still refused, also after another edit', async (view) => {
  const { shop, before } = await refusedSave(view, 'en')
  const told = () => refusals('en').filter((words) => FACT.en.test(words))
  await settle(2_500)
  expect(told()).not.toEqual([])
  if (view === 'phone') await switchTo('switchToVisual', 'en')
  await heading('Lamps for squares')
  if (view === 'phone') await switchTo('switchToSimple', 'en')
  for (let n = 0; n < 6; n++) {
    await settle(500)
    expect(told()).not.toEqual([])
  }
  expect(await draft(shop)).toEqual(before)
})

it.each(ALL)('the %s editor: a message about something else stays when the refusal goes', async (view) => {
  const { shop, before, undo } = await refusedSave(view, 'en', { other: true })
  const other = () => alerts().filter((words) => words.includes(OTHER))
  expect(other()).not.toEqual([])
  await undo()
  await savedByItself(shop, before.version)
  expect(other()).not.toEqual([])
  expect(refusals('en')).toEqual([])
})
