// Pages made before today's samples hold sections with the texts they were created with, and the publish leaves those out.
// When such a page is opened, a section that is EXACTLY the old starter gets today's sample instead. A section the merchant has
// changed in any way, however small, stays byte for byte as it is: these are the tests that matter most here.
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import { exampleMarks, localizeDefaultWording, withoutUnfilledExamples } from '@platform/renderer/unfilled-examples'
import type { PageData } from '@platform/sitespec'
import { describe, expect, it } from 'vitest'
import { replaceOldStarters } from '@/editor/old-starters'
import { fromPuckData, toPuckData } from '@/editor/puck-data'
import { defOf, jsonOf, type Props } from './w2-limits-kit.ts'
import { type Block, blocksOf, CHOICES, changesOf, LOCALES, LOOKS, OLD_TYPES, pageOf, SETTINGS, starter, today } from './w3-old-starters-kit.ts'

const hero = (id: string): Block => ({ type: 'Hero', props: { id, headline: 'Lamps for streets', align: 'start', media: { kind: 'none' } } })
const inside = (type: 'Section' | 'Columns' | 'Grid', slots: Props, id: string): Block => ({
  type,
  props: { ...(structuredClone(defOf(type).defaults) as Props), ...slots, id },
})
const refusals = (page: PageData) => {
  const read = fromPuckData(toPuckData(page), FULL_BLOCK_REGISTRY)
  return read.ok ? [] : read.issues
}
/** The same data with its keys in another order, which is how the database gives a page back */
const reordered = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(reordered)
    : value && typeof value === 'object'
      ? Object.fromEntries(
          Object.entries(value)
            .reverse()
            .map(([key, inner]) => [key, reordered(inner)]),
        )
      : value
/** One setting for each look a type has: its variants, and the `look` some types have of their own */
function looksOf(type: string): Props[] {
  const own = jsonOf(defOf(type).props).properties?.look?.enum ?? []
  return [...(defOf(type).variants ?? []).map((_variant) => ({ _variant })), ...own.map((look) => ({ look }))]
}
/** Nothing about the page is different afterwards, down to the order of its keys */
function stays(page: PageData, locale: (typeof LOCALES)[number], why = '') {
  const before = JSON.stringify(page)
  const { page: after, replaced } = replaceOldStarters(page, locale)
  expect(replaced, why).toEqual([])
  expect(JSON.stringify(after), why).toBe(before)
}

it('the tests cover the 27 types the publish leaves out, and find what can be changed in each', () => {
  expect(new Set(OLD_TYPES).size).toBe(27)
  // today's publish leaves every one of them out, alone on a page
  for (const type of OLD_TYPES) expect(withoutUnfilledExamples(pageOf(starter(type)), 'en').content, type).toEqual([])
  for (const type of OLD_TYPES) {
    const changes = changesOf(type)
    expect(changes.length, type).toBeGreaterThanOrEqual(4)
    for (const { name, props } of changes) expect(props, `${type} ${name}`).not.toEqual(defOf(type).defaults)
  }
  const names = (type: string) => changesOf(type).map(({ name }) => name)
  expect(names('Announcement')).toEqual(expect.arrayContaining(['link: filled', 'linkLabel: filled', 'text: cleared']))
  expect(names('ComparisonTable')).toEqual(expect.arrayContaining(['columns.0: another word', 'columns: another order', 'rows: one entry more at the end']))
  expect(names('FeatureStrip')).toEqual(
    expect.arrayContaining([
      'items.1.title: another word',
      'items.1.icon: another one chosen',
      'items.1.text: filled',
      'items: entry 2 taken out',
      'items: another order',
    ]),
  )
  expect(names('AboutStory')).toEqual(expect.arrayContaining(['image: filled', 'title: another word', 'story.blocks.0.children.0.text: another word']))
})

describe.each(LOCALES)('an untouched old section on a page in %s', (locale) => {
  it.each(OLD_TYPES)('%s gets the sample of today', (type) => {
    const page = pageOf(starter(type))
    for (const before of [page, localizeDefaultWording(page, locale)]) {
      const { page: after, replaced } = replaceOldStarters(before, locale)
      expect(blocksOf(after)).toEqual([today(type, locale)])
      expect(after.root).toEqual(page.root)
      expect(replaced).toEqual([{ id: `old-${type}`, type }])
      expect(refusals(after)).toEqual([])
      // the publish takes all of it, as it is
      expect(withoutUnfilledExamples(after, locale)).toEqual(after)
      expect(exampleMarks(after, locale)).toEqual([])
    }
  })

  it('all of them on one page, each in its place between sections of the merchant, and a second time nothing', () => {
    const page = pageOf(hero('first'), ...OLD_TYPES.flatMap((type, n) => [starter(type), hero(`between-${n}`)]))
    const before = structuredClone(page)
    const { page: after, replaced } = replaceOldStarters(page, locale)
    expect(page, 'the page that was handed over is not written into').toEqual(before)
    expect(blocksOf(after)).toEqual([hero('first'), ...OLD_TYPES.flatMap((type, n) => [today(type, locale), hero(`between-${n}`)])])
    expect(replaced).toEqual(OLD_TYPES.map((type) => ({ id: `old-${type}`, type })))
    expect(refusals(after)).toEqual([])
    stays(after, locale)
  })
})

describe('an untouched old section', () => {
  it.each(OLD_TYPES)('%s is found however the database orders its keys', (type) => {
    const page = reordered(pageOf(starter(type))) as PageData
    const { page: after, replaced } = replaceOldStarters(page, 'en')
    expect(blocksOf(after)).toEqual([today(type, 'en')])
    expect(replaced).toHaveLength(1)
  })

  it.each(OLD_TYPES)('%s keeps its look, style, motion, devices, place and being hidden', (type) => {
    const looks = looksOf(type)
    for (const extra of [LOOKS, ...Object.entries(LOOKS).map(([key, value]) => ({ [key]: value })), ...looks]) {
      const page = pageOf(starter(type, 'kept', extra))
      expect(refusals(page), JSON.stringify(extra)).toEqual([])
      const { page: after, replaced } = replaceOldStarters(page, 'en')
      expect(blocksOf(after), JSON.stringify(extra)).toEqual([today(type, 'en', 'kept', extra)])
      expect(replaced).toEqual([{ id: 'kept', type }])
      expect(refusals(after)).toEqual([])
    }
  })

  it.each(Object.entries(SETTINGS))('%s keeps the settings the merchant chose', (type, settings) => {
    for (const extra of [settings, ...Object.entries(settings).map(([key, value]) => ({ [key]: value }))]) {
      const page = pageOf(starter(type, 'kept', extra))
      expect(refusals(page)).toEqual([])
      const { page: after, replaced } = replaceOldStarters(page, 'en')
      expect(blocksOf(after), JSON.stringify(extra)).toEqual([today(type, 'en', 'kept', extra)])
      expect(replaced).toHaveLength(1)
    }
  })

  it.each(Object.entries(CHOICES))('%s does not lose a choice of the merchant that is no text', (type, choices) => {
    for (const [key, value] of Object.entries(choices)) {
      const page = pageOf(starter(type, 'kept', { [key]: value }))
      expect(refusals(page)).toEqual([])
      const { page: after, replaced } = replaceOldStarters(page, 'en')
      expect(blocksOf(after)[0]?.props[key], key).toEqual(value)
      // filled as a whole or left alone as a whole, and told about only when it was filled
      expect(blocksOf(after)[0]).toEqual(replaced.length ? today(type, 'en', 'kept', { [key]: value }) : blocksOf(page)[0])
    }
  })

  it('twice on a page is two sections, each with its own id', () => {
    const { page, replaced } = replaceOldStarters(pageOf(starter('Faq', 'one'), starter('Faq', 'two')), 'en')
    expect(blocksOf(page)).toEqual([today('Faq', 'en', 'one'), today('Faq', 'en', 'two')])
    expect(replaced).toEqual([
      { id: 'one', type: 'Faq' },
      { id: 'two', type: 'Faq' },
    ])
    // a list of one must not be a list of the other
    const [one, two] = blocksOf(page)
    expect(one?.props.items).not.toBe(two?.props.items)
  })

  it.each(OLD_TYPES)('%s inside a background area, columns and a grid', (type) => {
    const nest = (one: (id: string) => Block) =>
      pageOf(
        inside('Section', { children: [hero('a'), one('in-section'), hero('b')], _style: { space: 'small' } }, 'section'),
        inside('Columns', { first: [one('in-first')], second: [hero('c'), one('in-second')] }, 'columns'),
        inside('Grid', { items: [one('in-grid'), hero('d')] }, 'grid'),
        inside('Section', { children: [inside('Columns', { first: [hero('e')], second: [one('deep')] }, 'inner')] }, 'outer'),
      )
    const page = nest((id) => starter(type, id))
    const before = structuredClone(page)
    const { page: after, replaced } = replaceOldStarters(page, 'zh-CN')
    expect(page).toEqual(before)
    expect(after).toEqual(nest((id) => today(type, 'zh-CN', id)))
    expect(replaced).toEqual(['in-section', 'in-first', 'in-second', 'in-grid', 'deep'].map((id) => ({ id, type })))
    expect(refusals(after)).toEqual([])
    expect(withoutUnfilledExamples(after, 'zh-CN')).toEqual(after)
    stays(after, 'zh-CN')
  })
})

describe('a section the merchant has changed stays byte for byte', () => {
  it.each(OLD_TYPES)('%s, after any single change of its content', (type) => {
    for (const { name, props } of changesOf(type)) {
      const changed = { type, props: { ...props, id: 'edited' } }
      for (const locale of ['en', 'zh-CN'] as const) stays(pageOf(changed), locale, `${type} ${name}`)
      // also with looks of its own, and inside another section
      stays(pageOf({ type, props: { ...changed.props, ...LOOKS } }), 'en', `${type} ${name}, with looks`)
      stays(pageOf(inside('Section', { children: [changed] }, 'area')), 'en', `${type} ${name}, in an area`)
    }
  })

  it.each(OLD_TYPES)('%s beside an untouched one of the same type', (type) => {
    for (const { name, props } of changesOf(type)) {
      const changed = { type, props: { ...props, id: 'edited' } }
      const { page, replaced } = replaceOldStarters(pageOf(changed, starter(type, 'untouched'), changed), 'en')
      expect(blocksOf(page), name).toEqual([changed, today(type, 'en', 'untouched'), changed])
      expect(replaced, name).toEqual([{ id: 'untouched', type }])
    }
  })

  // the publish drops only the example entries of these; here one own entry is enough to leave the whole list alone
  it.each([
    ['FeatureStrip', 'items', { icon: 'truck', title: 'We ship on Fridays' }],
    ['Faq', 'items', { question: 'Do you ship?', answer: { blocks: [{ type: 'p', children: [{ text: 'On Fridays.' }] }] } }],
    ['Accordion', 'items', { heading: 'Shipping', body: { blocks: [{ type: 'p', children: [{ text: 'On Fridays.' }] }] } }],
    ['Tabs', 'items', { label: 'Shipping', content: { blocks: [{ type: 'p', children: [{ text: 'On Fridays.' }] }] } }],
    ['CaseStudies', 'items', { title: 'Port lights', summary: 'Two hundred lamps.', results: [] }],
    ['OemProcess', 'steps', { stepNumber: 2, title: 'Call us', description: 'On Fridays.' }],
    ['SocialFollow', 'profiles', { network: 'facebook', url: 'https://www.facebook.com/our-lamps' }],
    ['SocialFeed', 'posts', { network: 'facebook', url: 'https://www.facebook.com/our-lamps/posts/1', caption: 'New lamps' }],
  ])('%s with an untouched entry and one of the merchant', (type, list, entry) => {
    const old = starter(type).props[list] as unknown[]
    for (const entries of [
      [...old, entry],
      [entry, ...old],
    ]) {
      const page = pageOf(starter(type, 'mixed', { [list]: entries }))
      expect(refusals(page)).toEqual([])
      stays(page, 'en')
    }
  })

  it('an announcement with a link and the old sentence', () => {
    for (const link of [{ kind: 'inquiry' }, { href: 'https://a.example.test/offer' }]) stays(pageOf(starter('Announcement', 'bar', { link })), 'en')
    stays(pageOf(starter('Announcement', 'bar', { link: { kind: 'inquiry' }, linkLabel: 'See the offer' })), 'en')
  })

  it('a comparison with only the names of its columns changed', () => {
    stays(pageOf(starter('ComparisonTable', 'table', { columns: ['LED', 'Halogen'] })), 'en')
  })

  it('an old section whose text was translated by the merchant', () => {
    stays(pageOf(starter('Heading', 'h', { text: '标题' }), starter('StaticMap', 'm', { address: '工业园区' })), 'zh-CN')
  })
})

describe('other sections', () => {
  const others = FULL_BLOCK_REGISTRY.list().filter((def) => !OLD_TYPES.includes(def.type))

  it('of every other type are never touched, as they were created or as they come today', () => {
    expect(others.length).toBe(40)
    for (const def of others)
      for (const locale of LOCALES) {
        stays(pageOf(starter(def.type, 'other')), locale, def.type)
        stays(pageOf(today(def.type, locale, 'other')), locale, def.type)
      }
  })

  it.each(LOCALES)('added today with their sample are never touched, %s', (locale) => {
    for (const type of OLD_TYPES) {
      stays(pageOf(today(type, locale)), locale, type)
      // a sample in another language than the page is a sample all the same
      for (const other of LOCALES) stays(pageOf(today(type, other)), locale, `${type} in ${other}`)
    }
  })

  it('a page with nothing on it stays', () => {
    stays(pageOf(), 'en')
    stays(pageOf(inside('Section', { children: [] }, 'empty'), inside('Columns', { first: [], second: [] }, 'two')), 'en')
  })
})
