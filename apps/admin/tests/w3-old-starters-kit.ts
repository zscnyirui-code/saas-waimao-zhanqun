// For the tests of old starters (`w3-old-starters*.test.ts`): a page made before today's samples still holds the texts its
// sections were created with. What a merchant could have changed in such a section is read from the schemas, so a new field is
// covered without touching a test.
import { sampleProps } from '@platform/renderer/section-samples'
import type { PageData } from '@platform/sitespec'
import { defOf, type Json, jsonOf, type Props } from './w2-limits-kit.ts'

export type Block = { type: string; props: Props }
export type PageLocale = 'en' | 'zh-CN' | 'zh-TW' | 'ar'
export const LOCALES = ['en', 'zh-CN', 'zh-TW', 'ar'] as const

/** The publish leaves these out as a whole while nobody has touched them */
export const WHOLE = [
  'Announcement',
  'ArticleList',
  'ArticleBody',
  'Catalog',
  'CompanyTimeline',
  'ComparisonTable',
  'DownloadList',
  'GlobalTrade',
  'Pricing',
  'Purchase',
  'RichText',
  'Showcase',
  'TeamGrid',
  'TradeShows',
  'Video',
] as const
export const PARTLY = [
  'AboutStory',
  'FeatureStrip',
  'Faq',
  'Accordion',
  'Tabs',
  'CaseStudies',
  'OemProcess',
  'SocialFollow',
  'SocialFeed',
  'Heading',
  'TextRow',
  'StaticMap',
] as const
export const OLD_TYPES: readonly string[] = [...WHOLE, ...PARTLY]

/** Every shared setting a section can carry, none of it content */
export const LOOKS = {
  _style: { color: '#123456', fontSize: 20, space: 'large' },
  _motion: 'fade-up',
  _devices: { phone: { hide: true }, desktop: { move: 1 } },
  _place: { cols: 2, rows: 1 },
  hidden: true,
}
/** Settings of one type: the brief's list. `ComparisonTable.columns` has the same name and holds the merchant's words, so it is not here. */
export const SETTINGS: Readonly<Record<string, Props>> = {
  Announcement: { tone: 'promo' },
  ArticleList: { columns: 2, limit: 9, showDate: false },
  RichText: { width: 'narrow' },
  ComparisonTable: { highlightRecommended: true, showUnitRow: false },
}
/** Choices outside that list that say nothing either. The contract leaves open whether such a section is filled; the choice stays. */
export const CHOICES: Readonly<Record<string, Props>> = {
  Heading: { level: 'h3', align: 'center' },
  TextRow: { icon: 'truck', align: 'center' },
  Accordion: { allowMultiple: true },
  OemProcess: { layoutStyle: 'vertical' },
  Purchase: { hostedCheckoutUrl: 'https://pay.example.test/lamps' },
}

export const starter = (type: string, id = `old-${type}`, extra: Props = {}): Block => ({
  type,
  props: { ...(structuredClone(defOf(type).defaults) as Props), ...structuredClone(extra), id },
})
/** The same section as the library puts it on a page today; Arabic has no samples of its own */
export const today = (type: string, locale: PageLocale, id = `old-${type}`, extra: Props = {}): Block => ({
  type,
  props: { ...sampleProps(defOf(type), locale === 'ar' ? 'en' : locale), ...structuredClone(extra), id },
})
export const pageOf = (...content: Block[]): PageData => structuredClone({ root: { props: { title: 'Lamps' } }, content }) as unknown as PageData
export const blocksOf = (page: PageData) => page.content as unknown as Block[]

// ---------------------------------------------------------------- what a merchant can change

const branches = (schema: Json): Json[] => (schema.oneOf ?? schema.anyOf)?.flatMap(branches) ?? [schema]
const isFact = (schema: Json) => schema.properties?.$fact !== undefined

/** A value of the merchant's own for a field */
function own(schema: Json, key: string): unknown {
  const all = branches(schema).filter((one) => one.type !== 'null')
  const one = (all.find((branch) => branch.properties?.href) ?? all.find((branch) => !isFact(branch)) ?? all[0]) as Json
  if (isFact(one)) return { $fact: '11111111-1111-4111-8111-1111111111a1' }
  if (one.const !== undefined) return one.const
  if (one.enum) return one.enum.at(-1)
  if (one.type === 'boolean') return true
  if (one.type === 'number' || one.type === 'integer') return Math.max(one.minimum ?? 0, 4)
  if (one.type === 'array') return [own(one.items as Json, key)]
  if (one.properties?.blocks) return { blocks: [{ type: 'p', children: [{ text: 'Our own words' }] }] }
  if (one.properties) return Object.fromEntries(Object.entries(one.properties).map(([name, inner]) => [name, own(inner, name)]))
  if (one.format === 'uuid') return '55555555-5555-4555-8555-555555555555'
  if (/href|url/i.test(key)) return 'https://a.example.test/own'
  if (/dateiso|publisheddate/i.test(key)) return '2026-05-06'
  return 'Our own words'.slice(0, one.maxLength)
}

const IDENTITY = new Set(['id', '_v', 'hidden', 'look'])
/** The schema of `value` among several */
const branchOf = (schema: Json | undefined, value: unknown): Json => {
  const all = schema ? branches(schema) : []
  if (Array.isArray(value)) return all.find((one) => one.type === 'array') ?? {}
  const keys = Object.keys(value as object)
  const same = all.filter((one) => keys.every((key) => one.properties?.[key]))
  const tag = ['kind', 'type'].find((key) => keys.includes(key))
  return same.find((one) => !tag || one.properties?.[tag]?.const === (value as Props)[tag]) ?? same[0] ?? {}
}

export interface Change {
  /** where and what, as the merchant would say it */
  name: string
  props: Props
}
/** Every single change of the content of an untouched section. Looks and settings are not among them. */
export function changesOf(type: string): Change[] {
  const out: Change[] = []
  const start = structuredClone(defOf(type).defaults) as Props
  const put = (path: readonly (string | number)[], what: string, value: unknown) => {
    const props = structuredClone(start)
    const at = path.slice(0, -1).reduce<Props>((node, key) => node[key] as Props, props)
    if (value === undefined) delete at[path.at(-1) as string]
    else at[path.at(-1) as string] = structuredClone(value)
    out.push({ name: `${path.join('.')}: ${what}`, props })
  }
  const notContent = new Set([...IDENTITY, ...Object.keys(SETTINGS[type] ?? {}), ...Object.keys(CHOICES[type] ?? {}), 'showLeadTime'])
  const walk = (schema: Json | undefined, value: unknown, path: (string | number)[]): unknown => {
    const key = String(path.at(-1))
    if (typeof value === 'string') {
      // the kind of a node is not a thing one changes on its own
      if (key === 'type' || key === 'kind') return
      const choices = schema && branches(schema).find((one) => one.enum)?.enum
      if (choices)
        return put(
          path,
          'another one chosen',
          choices.find((one) => one !== value),
        )
      if (/^https?:/.test(value)) return put(path, 'another address', `${value}our-company`)
      put(path, 'another word', value.includes(' ') ? value.replace(/\S+$/, 'lamps') : 'Lamps')
      put(path, 'one word more', `${value} lamps`)
      put(
        path,
        'a capital letter changed',
        value.replace(/[a-z]/i, (one) => (one === one.toLowerCase() ? one.toUpperCase() : one.toLowerCase())),
      )
      put(path, 'cleared', '')
      return
    }
    if (typeof value === 'number') return put(path, 'another number', value + 1)
    if (typeof value === 'boolean') return put(path, 'switched', !value)
    if (value === null) return put(path, 'filled', own(schema as Json, key))
    const one = branchOf(schema, value)
    if (Array.isArray(value)) {
      const more = own(one.items as Json, key)
      put(path, 'one entry more at the end', [...value, more])
      if (value.length > 0) {
        put(path, 'one entry more at the start', [more, ...value])
        // what a press on "copy" does
        put(path, 'the last entry twice', [...value, value.at(-1)])
        put(path, 'all entries taken out', [])
      }
      for (const n of value.keys()) if (value.length > 1) put(path, `entry ${n + 1} taken out`, value.toSpliced(n, 1))
      if (value.length > 1) {
        put(path, 'another order', value.toReversed())
        put(path, 'the first two swapped', [value[1], value[0], ...value.slice(2)])
      }
      for (const [n, entry] of value.entries()) walk(one.items, entry, [...path, n])
      return
    }
    const fields = one.properties ?? {}
    for (const name of new Set([...Object.keys(value as object), ...Object.keys(fields)])) {
      if (path.length === 0 && (notContent.has(name) || name.startsWith('_'))) continue
      const inner = (value as Props)[name]
      if (inner === undefined) put([...path, name], 'filled', own(fields[name] as Json, name))
      else walk(fields[name], inner, [...path, name])
    }
  }
  walk(jsonOf(defOf(type).props), start, [])
  return out
}
