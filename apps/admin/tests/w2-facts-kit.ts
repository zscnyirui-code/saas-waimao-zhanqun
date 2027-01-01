// For the tests of confirmed facts inside the entries of a list (`w2-facts-*.test.ts`). The lists are read from the schemas, so a
// new block is covered without touching a test. Entry = one item of a list that is a setting of the block itself. Field = a key of
// the entry. A field that holds a confirmed fact anywhere inside belongs to the fact as a whole.
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import type { BlockDefinition, PageData } from '@platform/sitespec'
import { defOf, type Json, jsonOf, type Props } from './w2-limits-kit.ts'

export type Entry = Record<string, unknown>
export const FACTS = ['a1', 'b2', 'c3', 'd4'].map((end) => `11111111-1111-4111-8111-1111111111${end}`) as [string, string, string, string]
export const [F1, F2, F3, F4] = FACTS
export const BLOCK = 'part-292'

const isData = (value: unknown): value is Entry => value !== null && typeof value === 'object'
export const holdsFact = (value: unknown): boolean => isData(value) && ('$fact' in value || Object.values(value).some(holdsFact))
const branches = (schema: Json): Json[] => (schema.oneOf ?? schema.anyOf)?.flatMap(branches) ?? [schema]
const isFact = (schema: Json) => schema.properties?.$fact !== undefined
const isText = (schema: Json) => schema.properties?.blocks !== undefined
const takesFact = (schema: Json): boolean =>
  branches(schema).some((one) => isFact(one) || [...Object.values(one.properties ?? {}), ...(one.items ? [one.items] : [])].some(takesFact))

export interface FactList {
  def: BlockDefinition
  key: string
  name: string
  entry: Json
  /** the fields that may hold a fact */
  factFields: string[]
  /** an entry can also stand there without a fact */
  plainToo: boolean
}
const settings = FULL_BLOCK_REGISTRY.list().flatMap((def) =>
  Object.entries(jsonOf(def.props).properties ?? {})
    .filter(([key, schema]) => !(def.slots ?? []).includes(key) && takesFact(schema))
    .map(([key, schema]) => ({ def, key, schema })),
)
const entryOf = (schema: Json) => (schema.type === 'array' && schema.items?.properties && !isFact(schema.items) ? schema.items : undefined)
export const FACT_LISTS: FactList[] = settings.flatMap(({ def, key, schema }) => {
  const entry = entryOf(schema)
  if (!entry) return []
  const factFields = Object.entries(entry.properties ?? {}).flatMap(([field, inner]) => (takesFact(inner) ? [field] : []))
  const plainToo = factFields.every((field) => !isFact(entry.properties?.[field] as Json))
  return [{ def, key, name: `${def.type}.${key}`, entry, factFields, plainToo }]
})
/** Settings that may hold a fact and are no list of entries */
export const PLAIN_SETTINGS = settings.filter(({ schema }) => !entryOf(schema)).map(({ def, key }) => ({ def, key, name: `${def.type}.${key}` }))

/** A good value of a field. Its words are made of `tag`, so no two entries have a word in common. */
function fill(schema: Json, key: string, tag: string, fact: string | null): unknown {
  const all = branches(schema).filter((one) => one.type !== 'null')
  if (fact && all.some(isFact)) return { $fact: fact }
  const one = (all.find((branch) => branch.properties?.href) ?? all.find((branch) => !isFact(branch))) as Json
  if (one.const !== undefined) return one.const
  if (one.enum) return one.enum[0]
  if (isText(one)) return { blocks: [{ type: 'p', children: [{ text: `${tag}${key}` }, ...(fact ? [{ $fact: fact }] : [])] }] }
  if (one.type === 'boolean') return false
  if (one.type === 'number' || one.type === 'integer') return tag.charCodeAt(0) - 64
  if (one.type === 'string') {
    if (one.format === 'uuid') return `55555555-5555-4555-8555-5555555555${tag.charCodeAt(0).toString(16)}`
    if (key === 'href' || key === 'verifyUrl') return `https://a.example/${tag}`
    return `${tag}${key}`.slice(0, one.maxLength)
  }
  if (one.type === 'array') {
    const items = one.items as Json
    if (branches(items).some(isFact)) return [`${tag}${key}`, ...(fact ? [{ $fact: fact }] : [])]
    return takesFact(items) && !fact ? [] : [fill(items, key, tag, fact)]
  }
  return Object.fromEntries(Object.entries(one.properties ?? {}).map(([name, inner]) => [name, fill(inner, name, tag, fact)]))
}
/** An entry with every field filled. `facts` go into the fields that take one, in their order; the others hold words. */
export const entry = (list: FactList, tag: string, ...facts: string[]): Entry =>
  Object.fromEntries(
    Object.entries(list.entry.properties ?? {}).map(([field, schema]) => [field, fill(schema, field, tag, facts[list.factFields.indexOf(field)] ?? null)]),
  )
export const factFieldsOf = (one: Entry) => Object.keys(one).filter((field) => holdsFact(one[field]))
/** The same entry with all its words outside of the fact written anew; its picture, its product and its choices stay */
export const reworded = (one: Entry, from: string, to: string): Entry =>
  Object.fromEntries(
    Object.entries(one).map(([field, value]) => [
      field,
      holdsFact(value) ? value : JSON.parse(JSON.stringify(value).replaceAll(from, to).replaceAll(`/${to}`, `/${from}`)),
    ]),
  )
/** The fields of an entry that are words of their own, outside of the fact */
export const wordFields = (one: Entry, tag: string) => Object.keys(one).filter((field) => typeof one[field] === 'string' && String(one[field]).startsWith(tag))

/** The fields of an entry that are words of the merchant: no fact, picture, link, address, year, number or choice */
export const freeTexts = (list: FactList) =>
  wordFields(entry(list, 'Amber', F1), 'Amber').filter((field) => !list.factFields.includes(field) && field !== 'year')

export const blockWith = (list: Pick<FactList, 'def' | 'key'>, entries: unknown, id = BLOCK) => ({
  type: list.def.type,
  props: { ...(structuredClone(list.def.defaults) as Props), [list.key]: structuredClone(entries), id },
})
export const WHERE = ['on the page', 'in columns', 'in a section'] as const
export function pageWith(where: (typeof WHERE)[number], ...blocks: object[]): PageData {
  const inner = (type: string, slots: object) => [{ type, props: { ...(structuredClone(defOf(type).defaults) as Props), ...slots, id: 'area' } }]
  const content =
    where === 'on the page' ? blocks : where === 'in columns' ? inner('Columns', { first: [], second: blocks }) : inner('Section', { children: blocks })
  return { root: { props: { title: 'Home' } }, content } as unknown as PageData
}
/** What the schema has against a block */
export const against = (list: Pick<FactList, 'def' | 'key'>, entries: unknown): string[] => {
  const { id: _id, ...props } = blockWith(list, entries).props
  return (list.def.props.safeParse(props).error?.issues ?? []).map((issue) => `${issue.path.join('.')} ${issue.message}`)
}
