// Independent review of the old starters: a field the merchant emptied is the merchant's doing. The key is there, with '', null or
// an empty list, where the section had no such key when it was created, so the section stays as it is. Starters as they are really
// stored have no such keys: the library and the templates wrote the registry's defaults, an id, and at times a version and a look.
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import { localizeDefaultWording } from '@platform/renderer/unfilled-examples'
import { migratePageData } from '@platform/sitespec'
import { expect, it } from 'vitest'
import { replaceOldStarters } from '@/editor/old-starters'
import { defOf, type Json, jsonOf, type Props } from './w2-limits-kit.ts'
import { type Block, blocksOf, CHOICES, LOCALES, LOOKS, OLD_TYPES, pageOf, SETTINGS, starter, today } from './w3-old-starters-kit.ts'

const branches = (schema: Json): Json[] => (schema.oneOf ?? schema.anyOf)?.flatMap(branches) ?? [schema]
const NOT_CONTENT = new Set(['id', '_v', 'hidden', 'look', 'showLeadTime'])
const contentKeys = (type: string) =>
  Object.entries(jsonOf(defOf(type).props).properties ?? {}).filter(
    ([key]) => !NOT_CONTENT.has(key) && !key.startsWith('_') && !(key in (SETTINGS[type] ?? {})) && !(key in (CHOICES[type] ?? {})),
  )
/** What the editor leaves in a field that is cleared, by what the field holds */
const blanksFor = (schema: Json): unknown[] => {
  const all = branches(schema)
  const out: unknown[] = [null]
  if (all.some((one) => one.type === 'string')) out.push('')
  if (all.some((one) => one.type === 'array')) out.push([])
  if (all.some((one) => one.properties?.blocks)) out.push({ blocks: [] })
  return out
}
function stays(block: Block, why: string) {
  for (const locale of ['en', 'zh-CN'] as const)
    for (const page of [pageOf(block), pageOf({ type: 'Section', props: { ...(defOf('Section').defaults as Props), children: [block], id: 'area' } })]) {
      const before = JSON.stringify(page)
      const { page: after, replaced } = replaceOldStarters(page, locale)
      expect(replaced, why).toEqual([])
      expect(JSON.stringify(after), why).toBe(before)
    }
}

/** Every field that is not in the old starter, emptied; also inside the entries of its lists */
const emptied = (type: string): [string, Props][] => {
  const was = defOf(type).defaults as Props
  return contentKeys(type).flatMap(([key, schema]) => {
    if (!(key in was)) return blanksFor(schema).map((blank): [string, Props] => [`${key} is ${JSON.stringify(blank)}`, { [key]: blank }])
    const entry = branches(schema).find((one) => one.type === 'array')?.items?.properties
    const list = was[key]
    const [first, ...rest] = Array.isArray(list) ? list : []
    if (!entry || !first) return []
    return Object.entries(entry)
      .filter(([field]) => !(field in first))
      .flatMap(([field, inner]) =>
        blanksFor(inner).map((blank): [string, Props] => [`${key}.0.${field} is ${JSON.stringify(blank)}`, { [key]: [{ ...first, [field]: blank }, ...rest] }]),
      )
  })
}

it('there are fields to empty', () => {
  const none = OLD_TYPES.filter((type) => emptied(type).length === 0)
  // these hold only fields that every old starter has, or looks
  expect(none.sort()).toEqual(['CompanyTimeline', 'ComparisonTable', 'DownloadList', 'Heading', 'RichText', 'TeamGrid', 'TextRow', 'TradeShows'])
  expect(emptied('Showcase').length).toBeGreaterThan(10)
  expect(emptied('FeatureStrip').map(([name]) => name)).toContain('items.0.text is ""')
})

it.each(OLD_TYPES)('%s with a field the merchant emptied stays', (type) => {
  for (const [name, extra] of emptied(type)) {
    stays(starter(type, 'emptied', extra), name)
    stays(starter(type, 'emptied', { ...extra, ...LOOKS }), `${name}, with looks`)
  }
  const all = emptied(type).filter(([name]) => !name.includes('.'))
  if (all.length > 0) stays(starter(type, 'emptied', Object.assign({}, ...all.map(([, extra]) => extra))), 'all of them')
})

it.each(OLD_TYPES)("%s with today's sample and everything in it cleared stays empty", (type) => {
  const sample = today(type, 'en', 'cleared')
  const keys = new Set(contentKeys(type).map(([key]) => key))
  const clear = (value: unknown) => (typeof value === 'string' ? '' : Array.isArray(value) ? [] : (value as Props | null)?.blocks ? { blocks: [] } : null)
  const props = Object.fromEntries(Object.entries(sample.props).map(([key, value]) => [key, keys.has(key) ? clear(value) : value]))
  stays({ type, props }, 'cleared')
})

it.each(OLD_TYPES)('%s as it is really stored is still found', (type) => {
  const now = (extra: Props) => [today(type, 'en', 'stored', extra)]
  const _v = defOf(type).version
  // the library wrote the defaults; a template also wrote the version and a look; migration writes the version
  for (const extra of [{}, { _v }, { _v, _variant: defOf(type).variants?.[0] }].filter((one) => !('_variant' in one) || one._variant)) {
    const { page, replaced } = replaceOldStarters(pageOf(starter(type, 'stored', extra)), 'en')
    expect(blocksOf(page), JSON.stringify(extra)).toEqual(now(extra))
    expect(replaced).toHaveLength(1)
  }
  // stored under the first version of the block, then migrated
  const { data } = migratePageData(pageOf(starter(type, 'stored', { _v: 1 })), FULL_BLOCK_REGISTRY)
  expect(blocksOf(replaceOldStarters(data, 'en').page)).toEqual(now({ _v }))
  // a key without a value is no key: it is never stored
  const key = contentKeys(type).find(([one]) => !(one in (defOf(type).defaults as Props)))?.[0]
  if (key) expect(replaceOldStarters(pageOf(starter(type, 'stored', { [key]: undefined })), 'en').replaced).toHaveLength(1)
})

// so one comparison with the registry's defaults is enough; this says so if that ever changes
it('none of the 27 starts with words the publish puts into the language of the page', () => {
  for (const locale of LOCALES) for (const type of OLD_TYPES) expect(blocksOf(localizeDefaultWording(pageOf(starter(type)), locale))).toEqual([starter(type)])
})
