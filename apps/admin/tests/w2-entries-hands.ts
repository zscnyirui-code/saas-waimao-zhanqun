// What the tests of the lists and of the links inside an entry share: opening a block, writing, undoing, and the blocks themselves.
import { renderBlock } from '@platform/renderer/block-html'
import { ALL_BUILTIN_THEMES } from '@platform/renderer/builtin-themes'
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import { act } from 'react'
import { afterEach, beforeAll, beforeEach, expect, type Mock, vi } from 'vitest'
import windowEn from '@/app/editor/window-messages/en.json'
import windowZh from '@/app/editor/window-messages/zh-CN.json'
import { fromPuckData } from '@/editor/puck-data'
import { sectionName } from '@/editor/section-catalog'
import { click, closeEditor, editorWindow, loadParts, openEditor, select, settle, store, until } from './c3-pr2299-window.ts'
import {
  at,
  branches,
  entryFields,
  exampleWith,
  FACT,
  FACT_WORDS,
  INNER_LINKS,
  INNER_LISTS,
  leave,
  type Path,
  pageOf,
  put,
  refused,
  restore,
  setting,
  stored,
  typeNumber,
  WITH_ENTRIES,
} from './w2-entries-kit.ts'
import { ADDRESS, cursor, type Field, fieldsIn, insert, type Json, type Lang, type Props } from './w2-limits-kit.ts'

export const LINES = ['Line A', 'Line B', 'Line C']
export const SAVE = { en: 'Save draft', 'zh-CN': '保存草稿' } as const
export type EntryCase = (typeof INNER_LISTS)[number]
export type Def = EntryCase['def']

export const open = async (def: Def, props: Props | Props[], lang: Lang = 'en') => {
  await openEditor({ page: pageOf(def, ...[props].flat()), locale: lang, props: { uiLocale: lang, factValues: { [FACT]: FACT_WORDS } } })
  await select(0)
}
export const write = async (field: Field, text: string) => {
  await cursor(field, 'all')
  await insert(field, text)
}
/** Puck writes its history 250 ms after a change */
export const HISTORY = 300
/** Undo or redo, as the button does it: the field is left, and the block may have to be picked again */
export const undo = async (way: 'back' | 'forward') => {
  await settle(HISTORY)
  await leave()
  await act(async () => store().history[way]())
  await settle()
  await select(0)
}
export const press = (name: string) => click([...document.querySelectorAll('button')].find((one) => one.textContent?.trim() === name))
/** The stored block is the old one with this one place changed, and can be saved */
export const only = (def: Def, before: Props, place: Path, now: unknown, n = 0) => {
  const { id: _id, ...after } = stored(n)
  expect(at(after, place)).toEqual(now)
  expect(JSON.parse(JSON.stringify(after))).toEqual(JSON.parse(JSON.stringify(put(before, place, now))))
  expect(refused(def, after)).toEqual([])
}

export const lists = INNER_LISTS.map((field) => [`${field.def.type}.${field.list}.*.${field.key}`, field] as const)
/** A block whose first entry holds these lines, with a second entry beside it */
export function withLines({ def, list, key }: EntryCase, lines: unknown) {
  const { props, entry } = exampleWith(def, list, key)
  const place = [...entry, key]
  const second = [...entry.slice(0, -1), 1, key]
  const made = put(put(props, second, ['Other 1', 'Other 2']), place, lines)
  return { props: made, place, top: String(entry[0]) }
}

export const links = INNER_LINKS.filter((field) => !field.list.startsWith('plan')).map(
  (field) => [`${field.def.type}.${field.list}.*.${field.key}`, field] as const,
)
export const HREF = `${ADDRESS}first`
export function withLink({ def, list, key }: EntryCase, link: unknown) {
  const { props, entry } = exampleWith(def, list, key)
  const place = [...entry, key]
  return { props: put(put(props, [...entry.slice(0, -1), 1, key], { kind: 'url', href: `${ADDRESS}second` }), place, link), place, top: String(entry[0]) }
}

/** One page with a text that is too long in every block: each save names the first one, which is then put right */
export async function toldInChinese(
  all: readonly (readonly [EntryCase, Props, Props])[],
  named: (told: string, field: EntryCase, n: number) => Promise<void> | void,
) {
  const blocks = all.map(([{ def }, long], n) => ({ type: def.type, props: { ...structuredClone(long), id: `s${n}` } }))
  await openEditor({ page: { root: { props: { title: 'Home' } }, content: blocks }, locale: 'zh-CN', props: { uiLocale: 'zh-CN' } })
  for (const [n, [field, , good]] of all.entries()) {
    await press(SAVE['zh-CN'])
    await settle(100)
    const told = document.querySelector('[data-save-problem]')?.textContent ?? ''
    expect(told).toContain(sectionName(field.def.type, 'zh-CN'))
    expect(told).not.toMatch(new RegExp(`\\b(${field.key}|href)\\b`))
    await named(told, field, n)
    await restore({ ...good, id: `s${n}` }, n)
  }
  await press(SAVE['zh-CN'])
  await settle(100)
  expect(document.querySelector('[data-save-problem]')).toBeNull()
}

// ---------------------------------------------------------------- what the tests of the review share (w2-entries-review-*.test.ts)

/** What the server does in these tests: it checks a page as the real one does, and publishes whatever it is given */
export function withServer(save: Mock, publish: Mock): void {
  beforeAll(loadParts, 60_000)
  beforeEach(() => {
    let version = 7
    publish.mockReset().mockResolvedValue({ ok: true, version: 3, releaseId: 'r', status: 'LIVE', storagePrefix: null, hostname: 'lamps.example.com' })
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
}

export type Entry = Record<string, unknown>
export const entriesAt = (key: string) => (at(stored(), key.split('.')) ?? []) as Entry[]
/** The buttons of the entries themselves: those of the first entry stand first, and the one that adds an entry stands last */
export const entryButton = (key: string, kind: 'remove' | 'move-down' | 'add', n = 0) => {
  const all = [...setting(key).querySelectorAll(`[data-list-action="${kind}"]`)]
  return kind === 'add' ? all.at(-1) : all[n]
}
/** Presses a button with the mouse: the field that was written in is left first */
export const pressOn = async (button: () => Element | undefined | Promise<Element | undefined>) => {
  await leave()
  await click(await button())
}
/** What a part of the settings tells the merchant about a value */
export const messages = (within: Element) =>
  [...within.querySelectorAll('[role="status"], [role="alert"]')].map((one) => (one.textContent ?? '').trim()).filter((words) => words !== '')

export const CONTEXT = {
  settings: { defaultLocale: 'en', contact: {}, header: { inquiryButton: { enabled: true, label: {} } } },
  locale: 'en',
  pagesById: new Map(),
  assets: new Map(),
  pictureUrl: (id: string) => `/${id}`,
  publicProductsById: new Map(),
  productSpecRows: () => [],
  certificateNames: () => [],
  siteInquiryHref: () => null,
  attachmentCopy: {},
  basketAddLabel: '',
  chatCopy: { dialogTitle: '', welcomeMessage: '', launcherLabel: '' },
  theme: ALL_BUILTIN_THEMES[0],
  canonicalUrl: '',
  hasPageInquiryForm: false,
  keepInquiryAnchor: true,
  inquiryAnchorAssigned: false,
  lcpAssigned: false,
}
/** The block as buyers get it, once per variant */
export const drawn = (def: Def, props: Props): Document[] =>
  [undefined, ...(def.variants ?? [])].map((variant) => {
    const block = { type: def.type, props: { ...props, id: 'block', ...(variant ? { _variant: variant } : {}) } }
    return new DOMParser().parseFromString(renderBlock(block as never, { ...CONTEXT } as never), 'text/html')
  })

/** The numbers of entries, by the schemas */
export const numbers = WITH_ENTRIES.flatMap((def) =>
  entryFields(def)
    .filter(({ list, schema }) => !list.includes('.') && branches(schema).some((one) => one.type === 'integer' || one.type === 'number'))
    .map(({ list, key, schema }) => [`${def.type}.${list}.*.${key}`, def, list, key, schema as Json & { maximum?: number }] as const),
)
export const numberBoxes = (key: string) => [...setting(key).querySelectorAll<HTMLInputElement>('input[type="number"]')]
export type NumberCase = (typeof numbers)[number]

/** The inner lists that need a line */
export const needOne = lists.filter(([, { schema }]) => branches(schema).some((one) => (one.minItems ?? 0) > 0))

/** The autosave waits two seconds */
export const AUTOSAVE = 2_300
export const status = () => document.querySelector('[data-autosave-status]')
export const SAVED = { en: windowEn.saved, 'zh-CN': windowZh.saved } as const
export const warnsOnLeaving = () => {
  const event = new Event('beforeunload', { cancelable: true })
  window.dispatchEvent(event)
  return event.defaultPrevented
}
/** Until the header says so, which takes the autosave its time */
export const saved = (lang: Lang = 'en') => until(() => status()?.textContent === SAVED[lang], 'saving')
export const pressPublish = async () => {
  await leave()
  await click(editorWindow().querySelector('[data-prominent-cta="publish"]'))
}
/** Publishes, and leaves it the time in which something could go live that must not */
export const publishNow = async () => {
  await pressPublish()
  await settle(400)
}
/** What the bar and the messages say, not the settings */
export const announced = () => [...document.querySelectorAll('[data-publish-line], [data-sonner-toast]')].map((one) => one.textContent ?? '').join('\n')

/** Two or more equal entries with a number each, one of which is given a number that cannot be stored */
export function equalNumbers([, def, list, key, schema]: NumberCase, publish: Mock) {
  const WRONG = String(Math.max(7, (schema.maximum ?? 0) + 2))
  const SAME = 'Same words'
  const example = exampleWith(def, list, key)
  const text = Object.entries(at(example.props, example.entry) as Entry).find(([name, value]) => typeof value === 'string' && name !== key)?.[0] as string
  const begin = async (count = 2) => {
    const entry = { ...(at(example.props, example.entry) as Entry), [text]: SAME, [key]: 1 }
    await open(def, { ...example.props, [list]: Array.from({ length: count }, () => structuredClone(entry)) })
  }
  const box = (n: number) => numberBoxes(list)[n] as HTMLInputElement
  const wait = async (n: number) => {
    await typeNumber(box(n), WRONG)
    await settle()
  }
  /** The text boxes of that field, one for each entry */
  const words = (n: number) => fieldsIn(partOf(n)).find((one) => [SAME, 'Changed'].includes(one.value)) as Field
  /** The entry of a number: the largest part of the settings with no other number in it */
  const partOf = (n: number): HTMLElement => {
    let part: HTMLElement = box(n)
    const top = setting(list)
    while (part.parentElement && part.parentElement !== top && part.parentElement.querySelectorAll('input[type="number"]').length === 1)
      part = part.parentElement
    return part
  }
  /** Which boxes wait: each shows what was typed with a message, every other one the number of its entry without one */
  const waiting = (...which: number[]) => {
    const stands = entriesAt(list)
    expect(numberBoxes(list).map((one) => one.value)).toEqual(stands.map((entry, n) => (which.includes(n) ? WRONG : String(entry[key]))))
    for (const n of stands.keys()) expect(messages(partOf(n)), `entry ${n + 1}`).toHaveLength(which.includes(n) ? 1 : 0)
    if (which.length > 0) {
      expect(status()?.textContent).not.toBe(SAVED.en)
      expect(warnsOnLeaving()).toBe(true)
    }
  }
  const free = async () => {
    waiting()
    await saved()
    expect(warnsOnLeaving()).toBe(false)
    await pressPublish()
    await until(() => publish.mock.calls.length > 0, 'publishing')
  }
  const held = async () => {
    await publishNow()
    expect(publish).not.toHaveBeenCalled()
  }
  return { WRONG, SAME, text, begin, box, wait, words, waiting, free, held }
}
