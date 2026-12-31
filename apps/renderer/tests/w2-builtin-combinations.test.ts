// The ready-made combinations as data: what they are made of, what they are called, and that they bring no words of their
// own. The words come from the samples of the section library, so nothing here can state a fact about a shop.
import { describe, expect, it } from 'vitest'
import { BUILTIN_COMBINATIONS, COMBINATION_GROUPS } from '../src/builtin-combinations.ts'
import { FULL_BLOCK_REGISTRY } from '../src/extended-blocks.ts'

const LOCALES = ['en', 'zh-CN', 'zh-TW'] as const
const GROUPS = ['opening', 'products', 'proof', 'about', 'process', 'prices', 'questions', 'contact', 'news', 'closing']
const lookOf = (block: { type: string; variant?: string | undefined }) => block.variant ?? FULL_BLOCK_REGISTRY.get(block.type)?.variants?.[0] ?? ''
const all = BUILTIN_COMBINATIONS.map((combination) => [combination.id, combination] as const)

describe('the set', () => {
  it('has 24 combinations with ids of their own', () => {
    expect(BUILTIN_COMBINATIONS).toHaveLength(24)
    expect(new Set(BUILTIN_COMBINATIONS.map(({ id }) => id)).size).toBe(24)
    for (const { id } of BUILTIN_COMBINATIONS) expect(id).toMatch(/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/)
  })

  it('covers every job of an exporter’s site', () => {
    expect(COMBINATION_GROUPS.map(({ id }) => id)).toEqual(GROUPS)
    const used = new Set(BUILTIN_COMBINATIONS.map(({ group }) => group as string))
    expect([...used].sort()).toEqual([...GROUPS].sort())
  })

  it('never offers the same sections in the same looks twice', () => {
    const lists = BUILTIN_COMBINATIONS.map(({ blocks }) => blocks.map((block) => `${block.type}/${lookOf(block)}`).join(' + '))
    expect(lists.filter((list, n) => lists.indexOf(list) !== n)).toEqual([])
  })

  it('uses at least 30 kinds of sections', () => {
    expect(new Set(BUILTIN_COMBINATIONS.flatMap(({ blocks }) => blocks.map(({ type }) => type))).size).toBeGreaterThanOrEqual(30)
  })
})

describe('names', () => {
  it.each(LOCALES)('are short, different from each other and in the language: %s', (locale) => {
    for (const items of [BUILTIN_COMBINATIONS, COMBINATION_GROUPS]) {
      const names = items.map(({ name }) => name[locale])
      expect(new Set(names).size).toBe(items.length)
      for (const name of names) {
        expect(name).toBe(name.trim())
        expect(name.length).toBeGreaterThan(1)
        expect(name.length).toBeLessThanOrEqual(40)
        if (locale === 'en') expect(name).not.toMatch(/\p{Script=Han}/u)
        else expect(name).toMatch(/\p{Script=Han}/u)
        expect(name).not.toMatch(/\b(block|preset|variant|component|hero|cta|faq|oem|grid)\b|区块|區塊|组件|組件|变体|變體/i)
      }
    }
  })

  it('are written in Traditional Chinese for zh-TW', () => {
    for (const { name } of [...BUILTIN_COMBINATIONS, ...COMBINATION_GROUPS]) {
      expect(name['zh-TW']).not.toMatch(/[产质证书图厂价样关问联闻运时间后与发计单们实题议资讯标题对应优选观众团队历缩订购]/)
    }
  })
})

/** Settings a reader never sees as words */
const SETTING = /^[A-Za-z0-9_-]{1,40}$/
const NEVER =
  /^(id|_v|_variant|evidenceRef|rating|value|values|assetId|url|href|link|productIds|certificates|authorName|company|quote|examples|title|headline|subheadline|subtitle|label|text|intro|message|description|name|alt|items)$/

describe.each(all)('%s', (_id, { blocks }) => {
  it('is two to five sections that exist, in looks they have', () => {
    expect(blocks.length).toBeGreaterThanOrEqual(2)
    expect(blocks.length).toBeLessThanOrEqual(5)
    for (const { type, variant } of blocks) {
      const def = FULL_BLOCK_REGISTRY.get(type)
      expect(def, type).toBeDefined()
      if (variant !== undefined) expect(def?.variants ?? [], type).toContain(variant)
    }
  })

  it('has at most one form', () => {
    expect(blocks.filter(({ type }) => type === 'InquiryForm' || type === 'ContactForm').length).toBeLessThanOrEqual(1)
  })

  it('sets how sections look, and brings no words, evidence or pictures', () => {
    const visit = (value: unknown, path: string): void => {
      if (typeof value === 'string') {
        expect(value, path).toMatch(SETTING)
      } else if (value !== null && typeof value === 'object') {
        for (const [key, item] of Object.entries(value)) {
          expect(key, path).not.toMatch(NEVER)
          visit(item, `${path}.${key}`)
        }
      }
    }
    for (const { type, props } of blocks) {
      if (!props) continue
      const def = FULL_BLOCK_REGISTRY.get(type)
      visit(props, type)
      // a setting the section does not know would be dropped or refused later
      const known = Object.keys(def?.props.shape ?? {})
      for (const key of Object.keys(props)) expect(known, type).toContain(key)
      // single English words are words all the same
      const wording = Object.entries(def?.defaults ?? {}).filter(([, value]) => typeof value === 'string' && /\s/.test(value as string))
      for (const [key] of wording) expect(Object.keys(props), type).not.toContain(key)
      expect(def?.props.safeParse({ ...def.defaults, ...props }).error?.issues ?? [], type).toEqual([])
    }
  })
})
