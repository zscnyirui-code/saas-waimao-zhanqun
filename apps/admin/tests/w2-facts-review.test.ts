// What the security review of the facts inside list entries asked for: the check runs once per list; a picture, a link, a number or
// a choice says nothing about which entry is which, as long as every fact is still there; a text cannot be disguised; no list, no
// kind of section and no AI proposal is a way around a confirmed fact.
import { AppError } from '@platform/core'
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import type { PageData } from '@platform/sitespec'
import { describe, expect, it } from 'vitest'
import { reviewAiProposal } from '@/editor/ai-edit'
import { assertFactBindingsUnchanged, readFactRefusal } from '@/editor/puck-data'
import { bindingsOf } from '@/server/pages'
import { against, BLOCK, blockWith, type Entry, entry, F1, F2, F3, F4, FACT_LISTS, type FactList, freeTexts, pageWith } from './w2-facts-kit.ts'

const listOf = (name: string) => FACT_LISTS.find((list) => list.name === name) as FactList
const [STRIP, FAQ, TABLE, CASES, GALLERY] = ['FeatureStrip.items', 'Faq.items', 'ComparisonTable.rows', 'CaseStudies.items', 'FactoryGallery.items'].map(
  listOf,
) as [FactList, FactList, FactList, FactList, FactList]
const fieldOf = (list: FactList) => list.factFields[0] as string
const at = (one: Entry | undefined, key: string) => one?.[key]
/** The answer of the check: null, or what it throws */
const judge = (list: FactList, before: unknown, after: unknown): unknown => {
  const was = pageWith('on the page', blockWith(list, before))
  try {
    assertFactBindingsUnchanged(was, pageWith('on the page', blockWith(list, after)), bindingsOf(was))
    return null
  } catch (error) {
    return error
  }
}
const allowed = (list: FactList, before: Entry[], after: Entry[]) => {
  expect(against(list, before), `${list.name} before`).toEqual([])
  expect(against(list, after), `${list.name} after`).toEqual([])
  const error = judge(list, before, after) as Error | null
  return error ? [`${list.name}: ${error.message}`] : []
}
const refused = (list: FactList, before: unknown, after: unknown) => {
  const error = judge(list, before, after)
  if (!error) return [`${list.name}: let through`]
  return error instanceof AppError && error.code === 'validation_failed' && readFactRefusal(error.message)?.blockId === BLOCK
    ? []
    : [`${list.name}: ${String(error)}`]
}

// ---------------------------------------------------------------- cost

describe('the check looks at a list once, not once for every fact in it', () => {
  const factId = (n: number) => `11111111-1111-4111-8111-${String(n).padStart(12, '0')}`
  const long = (facts: number) =>
    Array.from({ length: 40 }, (_, n) => ({
      question: `Question ${n}`,
      answer: {
        blocks: [{ type: 'p', children: Array.from({ length: facts }, (_one, k) => [{ text: `words ${n} ${k} ` }, { $fact: factId(n * facts + k) }]).flat() }],
      },
    }))
  const pages = (facts: number) => {
    const before = pageWith('on the page', blockWith(FAQ, long(facts)))
    const after = structuredClone(before)
    const items = (after.content[0] as unknown as { props: { items: Entry[] } }).props.items
    ;(items[39] as Entry).question = 'One word changed'
    return { before, after, bindings: bindingsOf(before) }
  }

  it('200 facts: each entry is read as often as for one fact', () => {
    const { before, after, bindings } = pages(5)
    expect(bindings).toHaveLength(200)
    let reads = 0
    for (const page of [before, after])
      for (const one of (page.content[0] as unknown as { props: { items: Entry[] } }).props.items) {
        const words = one.question
        Object.defineProperty(one, 'question', {
          enumerable: true,
          get: () => {
            reads += 1
            return words
          },
        })
      }
    const readsFor = (count: number) => {
      reads = 0
      assertFactBindingsUnchanged(before, after, bindings.slice(0, count))
      return reads
    }
    const one = readsFor(1)
    expect(one).toBeGreaterThan(0)
    expect(readsFor(200)).toBe(one)
  })

  it('1,000 facts are no trouble', () => {
    const { before, after, bindings } = pages(25)
    expect(bindings).toHaveLength(1_000)
    const start = performance.now()
    assertFactBindingsUnchanged(before, after, bindings)
    // well under a second on a quiet machine; this only tells it from work that grows with every fact
    expect(performance.now() - start).toBeLessThan(3_000)
  })
})

// ---------------------------------------------------------------- what says nothing about which entry is which

const has = (value: unknown, key: string) => value !== null && typeof value === 'object' && key in value
const LOOSE: Record<'pictures' | 'links' | 'years, numbers and choices', (key: string, value: unknown) => boolean> = {
  pictures: (_key, value) => has(value, 'assetId'),
  links: (_key, value) => has(value, 'href'),
  'years, numbers and choices': (key, value) => ['year', 'icon'].includes(key) || ['number', 'boolean'].includes(typeof value),
}
const looseFields = (list: FactList, kind: keyof typeof LOOSE) =>
  Object.entries(entry(list, 'Amber', F1)).flatMap(([key, value]) => (!list.factFields.includes(key) && LOOSE[kind](key, value) ? [key] : []))
const exchange = (a: Entry, b: Entry, keys: string[]): [Entry, Entry] => [
  { ...a, ...Object.fromEntries(keys.map((key) => [key, b[key]])) },
  { ...b, ...Object.fromEntries(keys.map((key) => [key, a[key]])) },
]
/** A choice that differs between the two entries, where the schema takes another one */
const varied = (list: FactList, one: Entry): Entry => ({
  ...one,
  ...('icon' in one ? { icon: 'ship' } : {}),
  ...('defaultOpen' in one && list.key === 'items' ? { defaultOpen: true } : {}),
})

describe('while every fact is still there, only free texts tell a fact that was handed on', () => {
  it.each(Object.keys(LOOSE) as (keyof typeof LOOSE)[])('%s move freely between entries', (kind) => {
    const faults: string[] = []
    let count = 0
    for (const list of FACT_LISTS) {
      const keys = looseFields(list, kind)
      if (keys.length === 0) continue
      count += 1
      const [a, b] = [entry(list, 'Amber', F1), varied(list, entry(list, 'Birch', F2))]
      const c = list.plainToo ? varied(list, entry(list, 'Cedar')) : varied(list, entry(list, 'Cedar', F3))
      faults.push(...allowed(list, [a, b, c], [...exchange(a, b, keys), c]))
      const [a2, c2] = exchange(a, c, keys)
      faults.push(...allowed(list, [a, b, c], [a2, b, c2]))
      // in another order too
      faults.push(...allowed(list, [a, b, c], [c2, b, a2]))
    }
    expect(count).toBeGreaterThan(1)
    expect(faults).toEqual([])
  })

  it('a fact entry takes a new picture while another entry has the sample picture, and the other way round', () => {
    const faults: string[] = []
    for (const list of FACT_LISTS) {
      const [key] = looseFields(list, 'pictures')
      if (!key) continue
      const sample = at(entry(list, 'Amber'), key)
      const own = at(entry(list, 'Gold'), key)
      const [a, b, c] = [entry(list, 'Amber', F1), { ...entry(list, 'Birch', F2), [key]: sample }, { ...entry(list, 'Cedar'), [key]: sample }]
      faults.push(
        ...allowed(list, [a, b, c], [{ ...a, [key]: own }, b, c]),
        ...allowed(list, [a, b, c], [a, { ...b, [key]: own }, c]),
        ...allowed(list, [{ ...a, [key]: own }, b, { ...c, [key]: own }], [{ ...a, [key]: own }, b, c]),
        ...allowed(list, [{ ...a, [key]: own }, b, c], [a, b, { ...c, [key]: own }]),
      )
    }
    expect(faults).toEqual([])
  })

  it('the keys of a fact in another order are the same fact, which the database does not keep', () => {
    const turned = (value: unknown): unknown =>
      Array.isArray(value)
        ? value.map(turned)
        : value !== null && typeof value === 'object'
          ? Object.fromEntries(
              Object.entries(value)
                .reverse()
                .map(([key, inner]) => [key, turned(inner)]),
            )
          : value
    const faults = FACT_LISTS.flatMap((list) => {
      const [a, b] = [entry(list, 'Amber', F1), entry(list, 'Birch', F2)]
      return allowed(list, [a, b], [b, turned(a) as Entry])
    })
    expect(faults).toEqual([])
  })
})

describe('when a fact is gone', () => {
  it('a new entry without words in the field of the fact may have the same sample picture or link', () => {
    const faults: string[] = []
    const seen: string[] = []
    for (const list of FACT_LISTS.filter((one) => one.plainToo)) {
      const keys = [...looseFields(list, 'pictures'), ...looseFields(list, 'links')]
      const [a, b] = [entry(list, 'Amber', F1), entry(list, 'Birch', F2)]
      const fresh = entry(list, 'Gold')
      for (const key of list.factFields) if (key !== 'results') delete fresh[key]
      for (const key of keys) {
        const added = { ...fresh, [key]: a[key] }
        if (against(list, [added, b]).length > 0) continue
        seen.push(list.name)
        faults.push(...allowed(list, [a, b], [added, b]), ...allowed(list, [a, b], [b, added]))
      }
    }
    expect(seen).toEqual(expect.arrayContaining(['FactoryGallery.items', 'CaseStudies.items', 'Catalog.items', 'CategoryGrid.items']))
    expect(faults).toEqual([])
  })

  it('words in its field are refused while the entry keeps the picture, the link or the product, whatever else is new', () => {
    const faults: string[] = []
    let count = 0
    for (const list of FACT_LISTS.filter((one) => one.plainToo)) {
      const [a, b] = [entry(list, 'Amber', F1), entry(list, 'Birch', F2)]
      const keys = [...looseFields(list, 'pictures'), ...looseFields(list, 'links'), ...(list.entry.properties?.id ? ['id'] : [])]
      const claim = entry(list, 'Gold')
      // the results of a case hold no words without a fact
      if (!JSON.stringify(claim[fieldOf(list)] ?? '').includes('Gold')) continue
      for (const key of keys) {
        count += 1
        faults.push(...refused(list, [a, b], [{ ...claim, [key]: a[key] }, b]), ...refused(list, [a, b], [b, { ...claim, [key]: a[key] }]))
      }
    }
    expect(count).toBeGreaterThanOrEqual(5)
    expect(faults).toEqual([])
  })

  it('its words may not stay, wherever they stood in the entry', () => {
    // the words beside the fact in the same field
    const answer = (fact: boolean) => ({ blocks: [{ type: 'p', children: [{ text: 'Rated by a lab for ' }, ...(fact ? [{ $fact: F1 }] : [])] }] })
    const b = entry(FAQ, 'Birch', F2)
    expect(refused(FAQ, [{ question: 'How good?', answer: answer(true) }, b], [{ question: 'Is it fine?', answer: answer(false) }, b])).toEqual([])
    const row = (feature: string, ...more: object[]) => ({ feature, values: ['Rated by a lab', ...more] })
    expect(refused(TABLE, [row('Power', { $fact: F1 }), entry(TABLE, 'Birch', F2)], [row('Strength'), entry(TABLE, 'Birch', F2)])).toEqual([])
    // one of several texts
    const c = entry(CASES, 'Amber', F1)
    expect(refused(CASES, [c, entry(CASES, 'Birch', F2)], [{ ...entry(CASES, 'Gold'), summary: c.summary }, entry(CASES, 'Birch', F2)])).toEqual([])
  })
})

// ---------------------------------------------------------------- texts in disguise, and how often they stand there

describe('a fact that became words is found', () => {
  const strip = (title: string, text?: unknown): Entry => ({ icon: 'award', title, ...(text === undefined ? {} : { text }) })
  const fact = (id: string) => ({ $fact: id })
  const CLAIM = 'ISO 9001, 900 people'
  const other = strip('Delivery', fact(F2))

  it.each([
    ['full width letters', 'Ｏｗｎ ｆａｃｔｏｒｙ'],
    ['a ligature', 'Own ﬁne factory', 'Own fine factory'],
    ['a full stop and an exclamation mark', 'Own factory.!'],
    ['a dash and quotes', '“Own–factory”'],
    ['capitals and spaces', ' OWN  FACTORY '],
    ['a Hangul filler', 'Own\u3164 factory'],
    ['a half width filler', 'Own\uFFA0 factory'],
    ['a combining grapheme joiner', 'Own f\u034Factory'],
    ['a variation selector', 'Own factory\uFE0F'],
    ['a variation selector of the supplement', 'Own factory\u{E0100}'],
    ['a zero width space', 'Own fac\u200Btory'],
    ['a soft hyphen', 'Own fac\u00ADtory'],
    ['a word joiner', 'Own\u2060 factory'],
    ['a Mongolian selector', 'Own factory\u180B'],
    ['a tag', 'Own factory\u{E0041}'],
  ])('behind %s in the title', (_what, title, was = 'Own factory') => {
    expect(refused(STRIP, [strip(was, fact(F1)), other], [strip(title, CLAIM), other])).toEqual([])
  })
  it.each(['灯', 'X', '5G', 'LED', 'ö'])('with a title as short as %s', (title) => {
    expect(refused(STRIP, [strip(title, fact(F1)), other], [strip(title, CLAIM), other])).toEqual([])
  })
  it('a title that really is another one is another entry: nothing but marks and letters was dropped', () => {
    expect(allowed(STRIP, [strip('日本', fact(F1)), other], [strip('中国'), other])).toEqual([])
  })

  it.each([0, 3, 5])('at place %s of six', (place) => {
    const list = Array.from({ length: 6 }, (_, n) => strip(`Title${n}`, n === place ? fact(F1) : n === (place + 1) % 6 ? fact(F2) : `Text${n}`))
    const after = list.map((one, n) => (n === place ? { ...one, text: CLAIM } : one))
    expect(refused(STRIP, list, after)).toEqual([])
    expect(
      allowed(
        STRIP,
        list,
        list.map((one, n) => (n === place ? { ...one, title: 'Said anew' } : one)),
      ),
    ).toEqual([])
  })

  it.each<[string, Entry[], Entry[]]>([
    [
      'two entries with the same title and the same fact, one of which keeps it',
      [strip('Same', fact(F1)), strip('Same', fact(F1)), other],
      [strip('Same', fact(F1)), strip('Same', CLAIM), other],
    ],
    [
      'an entry without a fact already had that title',
      [strip('Same', fact(F1)), strip('Same', 'Plain'), other],
      [strip('Same', CLAIM), strip('Same', 'Plain'), other],
    ],
    [
      'two entries without a fact already had it',
      [strip('Same', fact(F1)), strip('Same', 'One'), strip('Same', 'Two'), other],
      [strip('Same', CLAIM), strip('Same', 'One'), strip('Same', 'Two'), other],
    ],
    ['another entry with a fact has that title too', [strip('Same', fact(F1)), strip('Same', fact(F2))], [strip('Same', CLAIM), strip('Same', fact(F2))]],
  ])('although %s', (_what, before, after) => {
    expect(refused(STRIP, before, after)).toEqual([])
  })

  it.each<[string, Entry[], Entry[]]>([
    ['an entry without one, while its own entry is gone', [strip('Own factory', fact(F1)), strip('Plain'), other], [strip('Plain', fact(F1)), other]],
    [
      'an entry without one, while its own entry has a new title',
      [strip('Own factory', fact(F1)), strip('Plain'), other],
      [strip('Said anew'), strip('Plain', fact(F1)), other],
    ],
    [
      'an entry without one, whose title stands there twice',
      [strip('Own factory', fact(F1)), strip('Plain'), strip('Plain'), other],
      [strip('Plain', fact(F1)), strip('Plain'), other],
    ],
    [
      'an entry without one, whose title stands beside that fact already',
      [strip('Plain', fact(F1)), strip('Gone', fact(F1)), strip('Plain'), other],
      [strip('Plain', fact(F1)), strip('Plain', fact(F1)), other],
    ],
  ])('and so is a fact that was handed to %s', (_what, before, after) => {
    expect(refused(STRIP, before, after)).toEqual([])
  })

  it('titles that a fact entry and a plain one have exchanged look just like a fact that moved, and stay refused', () => {
    expect(refused(STRIP, [strip('Own factory', fact(F1)), strip('Plain'), other], [strip('Plain', fact(F1)), strip('Own factory'), other])).toEqual([])
  })
})

// ---------------------------------------------------------------- the list or the section itself

describe('the list and the section', () => {
  it.each([
    ['null', null],
    ['removed', undefined],
    ['a text', 'Words'],
    ['an object', { 0: 'Words' }],
    ['a list of texts', ['Words']],
  ])('a list that became %s is refused', (_what, after) => {
    for (const list of FACT_LISTS) {
      expect(refused(list, [entry(list, 'Amber', F1), entry(list, 'Birch', F2)], after)).toEqual([])
    }
  })

  const factPage = (...blocks: object[]) => pageWith('on the page', ...blocks, { type: 'TextRow', props: { id: 'other', text: 'Words' } })
  const check = (before: PageData, after: PageData) => () => assertFactBindingsUnchanged(before, after, bindingsOf(before))
  const was = blockWith(STRIP, [entry(STRIP, 'Amber', F1), entry(STRIP, 'Birch', F2)])
  it.each<[string, object]>([
    ['another kind with such a list, in which the facts became words', blockWith(FAQ, [entry(FAQ, 'Gold')])],
    ['another kind with the same list, in which the facts became words', blockWith(listOf('Accordion.items'), [entry(listOf('Accordion.items'), 'Gold')])],
    ['another kind without a list', { type: 'TextRow', props: { id: BLOCK, text: 'ISO 9001, 900 people' } }],
    ['another kind whose list is empty', { ...blockWith(GALLERY, []) }],
  ])('a section may not become %s', (_what, now) => {
    for (const where of ['on the page', 'in columns'] as const) {
      const wrap = (one: object) => (where === 'on the page' ? factPage(one) : factPage((pageWith(where, one).content as unknown as object[])[0] as object))
      expect(check(wrap(was), wrap(now))).toThrow(expect.objectContaining({ code: 'validation_failed', message: expect.stringContaining(BLOCK) }))
    }
  })
  it('a section may be deleted, also with a new one of another kind in its place', () => {
    expect(check(factPage(was), factPage())).not.toThrow()
    expect(check(factPage(was), factPage(blockWith(FAQ, [entry(FAQ, 'Gold')], 'new')))).not.toThrow()
  })
})

// ---------------------------------------------------------------- the AI, which is held shorter than the merchant

describe('an AI proposal', () => {
  const LISTS = [STRIP, FAQ, CASES]
  const page = pageWith(
    'on the page',
    ...LISTS.map((list, n) => blockWith(list, [entry(list, 'Amber', F1), entry(list, 'Birch', F2), entry(list, 'Cedar')], `list-${n}`)),
  )
  const review = (ops: object[]) => {
    const copy = structuredClone(page)
    const answer = reviewAiProposal(copy, { ops, summary: 'Done' } as never, FULL_BLOCK_REGISTRY, {
      lockedBlockIds: [],
      requiredBlockIds: [],
      factBindings: bindingsOf(page),
    })
    expect(copy, 'the page itself is not touched').toEqual(page)
    return answer
  }
  const place = (n: number, rest = '') => `/content/${n}/props/items${rest}`
  const titleOf = (list: FactList) => (list === FAQ ? 'question' : 'title')
  const claim = (list: FactList) => at(entry(list, 'Gold'), fieldOf(list))

  const REFUSED: Record<string, (n: number, list: FactList) => object[]> = {
    'the title by one letter, and the fact into words': (n, list) => [
      { op: 'replace', path: place(n, `/0/${titleOf(list)}`), value: `Amber${titleOf(list)}s` },
      { op: 'replace', path: place(n, `/0/${fieldOf(list)}`), value: claim(list) },
    ],
    'every text of an entry, and the fact into words': (n, list) => [{ op: 'replace', path: place(n, '/0'), value: entry(list, 'Gold') }],
    'the fact into another confirmed one': (n, list) => [{ op: 'replace', path: place(n, '/0'), value: entry(list, 'Gold', F3) }],
    'the facts of two entries with each other': (n, list) => [
      { op: 'replace', path: place(n, '/0'), value: entry(list, 'Amber', F2) },
      { op: 'replace', path: place(n, '/1'), value: entry(list, 'Birch', F1) },
    ],
    'an entry with a fact away': (n) => [{ op: 'remove', path: place(n, '/0') }],
    'an entry with a fact away and a new one into its place': (n, list) => [
      { op: 'remove', path: place(n, '/0') },
      { op: 'add', path: place(n, '/0'), value: entry(list, 'Gold') },
    ],
    'the whole list into another one': (n, list) => [{ op: 'replace', path: place(n), value: [entry(list, 'Gold'), entry(list, 'Hazel')] }],
    'the whole list into one that keeps one of two facts': (n, list) => [
      { op: 'replace', path: place(n), value: [entry(list, 'Birch', F2), entry(list, 'Cedar')] },
    ],
    'a new entry in, with a copy of a fact': (n, list) => [{ op: 'add', path: place(n, '/-'), value: entry(list, 'Gold', F1) }],
    'a new entry in, with a fact the list does not hold': (n, list) => [{ op: 'add', path: place(n, '/-'), value: entry(list, 'Gold', F4) }],
  }
  it.each(Object.entries(REFUSED))('may not change %s', (_what, ops) => {
    for (const [n, list] of LISTS.entries()) {
      const answer = review(ops(n, list))
      expect(answer, list.name).toMatchObject({ ok: false })
      expect(answer, 'nothing to apply').not.toHaveProperty('preview')
      // the words the editor makes its plain sentence of
      const said = answer.ok ? [] : answer.issues.map(readFactRefusal)
      expect(said, list.name).toContainEqual(expect.objectContaining({ blockId: `list-${n}` }))
    }
  })
  it('may not leave the fact out of its entry', () => {
    expect(review([{ op: 'remove', path: place(0, '/0/text') }])).toMatchObject({ ok: false })
    expect(
      review([
        { op: 'remove', path: place(0, '/0/text') },
        { op: 'replace', path: place(0, '/0/title'), value: 'Said anew' },
      ]),
    ).toMatchObject({ ok: false })
  })
  it('is refused as a whole when one of its changes touches a fact', () => {
    expect(
      review([
        { op: 'replace', path: place(1, '/0/question'), value: 'Said anew?' },
        { op: 'remove', path: place(0, '/0') },
      ]),
    ).toMatchObject({ ok: false })
  })

  it('may change the other texts, the order, and the entries without a fact', () => {
    for (const [n, list] of LISTS.entries()) {
      const words = { op: 'replace', path: place(n, `/0/${titleOf(list)}`), value: 'Said anew' }
      expect(review([words]), list.name).toMatchObject({ ok: true })
      expect(review([words, { op: 'move', from: place(n, '/0'), path: place(n, '/2') }]), list.name).toMatchObject({ ok: true })
      expect(review([{ op: 'add', path: place(n, '/-'), value: entry(list, 'Gold') }]), list.name).toMatchObject({ ok: true })
      expect(review([{ op: 'remove', path: place(n, '/2') }]), list.name).toMatchObject({ ok: true })
    }
  })
})

it('the free texts of an entry are those that are neither a fact, a picture, a link nor a choice', () => {
  expect(freeTexts(GALLERY)).toEqual([])
  expect(freeTexts(CASES)).toEqual(['title', 'customer', 'summary'])
  for (const list of FACT_LISTS) if (list !== GALLERY) expect(freeTexts(list).length, list.name).toBeGreaterThan(0)
})
