// What the tests of the lists and of the links inside an entry share: opening a block, writing, undoing, and the blocks themselves.
import { act } from 'react'
import { expect } from 'vitest'
import { sectionName } from '@/editor/section-catalog'
import { click, openEditor, select, settle, store } from './c3-pr2299-window.ts'
import { at, exampleWith, FACT, FACT_WORDS, INNER_LINKS, INNER_LISTS, leave, type Path, pageOf, put, refused, restore, stored } from './w2-entries-kit.ts'
import { ADDRESS, cursor, type Field, insert, type Lang, type Props } from './w2-limits-kit.ts'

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
