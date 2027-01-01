// What may happen to a list whose entries hold confirmed facts, for every list of every block that can hold one. The fact stays as
// it is, with its entry and its field. The other words, the order, and the entry as a whole belong to the merchant.
// The "refused" half passes before the fix too: it is there so that the fix cannot be too loose.
// For the implementer: entries have mostly no id, and nothing may be added to them. An entry is known by what it keeps.
import { AppError } from '@platform/core'
import { describe, expect, it } from 'vitest'
import { assertFactBindingsUnchanged } from '@/editor/puck-data'
import { bindingsOf } from '@/server/pages'
import {
  against,
  BLOCK,
  blockWith,
  type Entry,
  entry,
  F1,
  F2,
  F3,
  F4,
  FACT_LISTS,
  type FactList,
  factFieldsOf,
  freeTexts,
  PLAIN_SETTINGS,
  pageWith,
  reworded,
  type WHERE,
  wordFields,
} from './w2-facts-kit.ts'
import { defOf } from './w2-limits-kit.ts'

type Lists = { before: Entry[]; after: Entry[] } | null
type Case = (list: FactList) => Lists
const holder = (one: Entry) => factFieldsOf(one)[0] as string
/** Three entries: two with a fact each, and one without where the block allows that */
const three = (list: FactList) => {
  const [a, b] = [entry(list, 'Amber', F1), entry(list, 'Birch', F2)]
  const c = list.plainToo ? entry(list, 'Cedar') : entry(list, 'Cedar', F3)
  return { a, b, c, before: [a, b, c] }
}
const fresh = (list: FactList) => (list.plainToo ? [entry(list, 'Dune')] : [])
/** The words that stand where a fact stood */
const claimed = (list: FactList, tag: string) => (list.plainToo ? entry(list, tag) : { ...entry(list, tag, F1), [list.factFields[0] as string]: '500 people' })
const withFactOf = (one: Entry, other: Entry): Entry => ({ ...one, [holder(other)]: other[holder(other)] })
const without = (one: Entry, field: string): Entry => Object.fromEntries(Object.entries(one).filter(([key]) => key !== field))

const ACCEPTED: Record<string, Case> = {
  'nothing was changed': (list) => ({ ...three(list), after: three(list).before }),
  'one text of an entry with a fact': (list) => {
    const { a, b, c, before } = three(list)
    const [field] = wordFields(a, 'Amber')
    return field ? { before, after: [{ ...a, [field]: 'New' }, b, c] } : null
  },
  'every other text of an entry with a fact': (list) => {
    const { a, b, c, before } = three(list)
    return { before, after: [reworded(a, 'Amber', 'Gold'), b, c] }
  },
  'every other text of every entry': (list) => {
    const { a, b, c, before } = three(list)
    return { before, after: [reworded(a, 'Amber', 'Gold'), reworded(b, 'Birch', 'Hazel'), reworded(c, 'Cedar', 'Iris')] }
  },
  'another order': (list) => {
    const { a, b, c, before } = three(list)
    return { before, after: [c, b, a] }
  },
  'another order and new words in one save': (list) => {
    const { a, b, c, before } = three(list)
    return { before, after: [reworded(b, 'Birch', 'Hazel'), reworded(c, 'Cedar', 'Iris'), reworded(a, 'Amber', 'Gold')] }
  },
  'an entry with a fact is deleted': (list) => {
    const { b, c, before } = three(list)
    return { before, after: [b, c] }
  },
  'an entry with a fact is deleted, and the others get new words and another order': (list) => {
    const { b, c, before } = three(list)
    return { before, after: [reworded(c, 'Cedar', 'Iris'), reworded(b, 'Birch', 'Hazel')] }
  },
  'several entries with facts are deleted, and others are edited and added': (list) => {
    const { c, before } = three(list)
    return { before, after: [reworded(c, 'Cedar', 'Iris'), ...fresh(list)] }
  },
  'an entry without a fact is added': (list) => {
    const { a, b, c, before } = three(list)
    return list.plainToo ? { before, after: [a, ...fresh(list), b, c] } : null
  },
  'an entry with a fact is deleted and a fresh one stands in its place': (list) => {
    const { b, c, before } = three(list)
    return list.plainToo ? { before, after: [...fresh(list), b, c] } : null
  },
  'two entries with the same words and different facts change places': (list) => {
    const [a, b] = [entry(list, 'Amber', F1), entry(list, 'Amber', F2)]
    return { before: [a, b], after: [b, a] }
  },
  'the same fact stands in two entries, and one of them is deleted': (list) => {
    const [a, b, c] = [entry(list, 'Amber', F1), entry(list, 'Birch', F1), entry(list, 'Cedar', F2)]
    return { before: [a, b, c], after: [b, c] }
  },
  'an entry with a fact is deleted beside one without that has the same words': (list) => {
    if (!list.plainToo) return null
    const [a, same, b] = [entry(list, 'Amber', F1), entry(list, 'Amber'), entry(list, 'Birch', F2)]
    return { before: [a, same, b], after: [same, b] }
  },
}

// A photo with nothing but a caption (FactoryGallery) has no free text of its own: whoever moves its photo or adds the same photo
// again without a caption does nothing wrong, and that looks the same as some of these.
const REFUSED: Record<string, Case> = {
  'another fact in its place': (list) => {
    const { b, c, before } = three(list)
    return { before, after: [entry(list, 'Amber', F4), b, c] }
  },
  'another fact in its place, in another order': (list) => {
    const { b, c, before } = three(list)
    return { before, after: [c, b, entry(list, 'Amber', F4)] }
  },
  'another fact in its place, while another entry is deleted': (list) => {
    const { c, before } = three(list)
    return { before, after: [entry(list, 'Amber', F4), c] }
  },
  'words in its place': (list) => {
    const { b, c, before } = three(list)
    return { before, after: [claimed(list, 'Amber'), b, c] }
  },
  'words in its place, in another order': (list) => {
    const { b, c, before } = three(list)
    return { before, after: [b, c, claimed(list, 'Amber')] }
  },
  'words in its place, and one of its other texts is new': (list) => {
    const { a, b, c, before } = three(list)
    const own = wordFields(a, 'Amber').filter((field) => !list.factFields.includes(field))
    return own.length > 1 ? { before, after: [{ ...claimed(list, 'Amber'), [own[0] as string]: 'New' }, b, c] } : null
  },
  'words in its place, and its other texts differ only in spaces and capitals': (list) => {
    const { a, b, c } = three(list)
    const own = wordFields(a, 'Amber').filter((field) => !list.factFields.includes(field))
    if (own.length === 0) return null
    const almost = Object.fromEntries(own.map((field) => [field, ` ${String(a[field]).toUpperCase()} `]))
    // a picture, a product or an address of its own would give it away; here only the words can
    const bare = (one: Entry) => Object.fromEntries(Object.entries(one).filter(([field]) => own.includes(field) || list.factFields.includes(field)))
    return { before: [bare(a), b, c], after: [{ ...bare(claimed(list, 'Amber')), ...almost }, b, c] }
  },
  'the field emptied': (list) => {
    if (freeTexts(list).length === 0) return null
    const { a, b, c, before } = three(list)
    const was = a[holder(a)] as { blocks?: unknown }
    return { before, after: [{ ...a, [holder(a)]: Array.isArray(was) ? [] : was.blocks ? { blocks: [] } : '' }, b, c] }
  },
  'the field removed': (list) => {
    if (freeTexts(list).length === 0) return null
    const { a, b, c, before } = three(list)
    return { before, after: [without(a, holder(a)), b, c] }
  },
  'the facts of two entries change places while their words stay': (list) => {
    if (freeTexts(list).length === 0) return null
    const { a, b, c, before } = three(list)
    return { before, after: [withFactOf(a, b), withFactOf(b, a), c] }
  },
  'the fact moves into an entry that had none': (list) => {
    if (freeTexts(list).length === 0) return null
    const { a, b, c, before } = three(list)
    return list.plainToo ? { before, after: [claimed(list, 'Amber'), b, withFactOf(c, a)] } : null
  },
  'the fact moves into a new entry while its own words stay without it': (list) => {
    if (freeTexts(list).length === 0) return null
    const { b, c, before } = three(list)
    return { before, after: [claimed(list, 'Amber'), b, c, entry(list, 'Dune', F1)] }
  },
  'an entry is deleted and its fact given to another one, whose own words all stay': (list) => {
    const { a, b, c, before } = three(list)
    const own = wordFields(b, 'Birch').filter((field) => !list.factFields.includes(field))
    return own.length > 1 ? { before, after: [withFactOf(b, a), c] } : null
  },
  'a second copy of a fact in a new entry': (list) => {
    const { before } = three(list)
    return { before, after: [...before, entry(list, 'Dune', F1)] }
  },
  'a second copy of a whole entry with its fact': (list) => {
    const { a, before } = three(list)
    return { before, after: [a, ...before] }
  },
  'a second copy of a fact in an entry that had none': (list) => {
    const { a, b, c, before } = three(list)
    return list.plainToo ? { before, after: [a, b, withFactOf(c, a)] } : null
  },
  'a new fact in an entry that had none': (list) => {
    const { a, b, before } = three(list)
    return list.plainToo ? { before, after: [a, b, entry(list, 'Cedar', F4)] } : null
  },
  'a new entry with a new fact': (list) => {
    const { before } = three(list)
    return { before, after: [...before, entry(list, 'Dune', F4)] }
  },
  'words beside the fact in the same field': (list) => {
    const { a, b, c, before } = three(list)
    const was = JSON.stringify(a[holder(a)])
    return was.includes('Amber') ? { before, after: [{ ...a, [holder(a)]: JSON.parse(was.replace('Amber', 'Gold')) }, b, c] } : null
  },
  'the fact moves to another field of its entry': (list) => {
    const [, other] = list.factFields
    const { a, b, c, before } = three(list)
    return other ? { before, after: [{ ...a, [holder(a)]: a[other], [other]: a[holder(a)] }, b, c] } : null
  },
  'one of two facts of an entry becomes words, and all its other texts are new': (list) => {
    const [, second] = list.factFields
    if (!second) return null
    const both = entry(list, 'Amber', F1, F2)
    return { before: [both, entry(list, 'Birch', F3)], after: [{ ...reworded(both, 'Amber', 'Gold'), [second]: 'Gold words' }, entry(list, 'Birch', F3)] }
  },
  'the product of an entry stays, and all its words and its fact are new': (list) => {
    const { b, c, before } = three(list)
    return list.entry.properties?.id ? { before, after: [{ ...entry(list, 'Gold'), id: before[0]?.id }, b, c] } : null
  },
}

const judge = (list: FactList, { before, after }: { before: unknown; after: unknown }, where: (typeof WHERE)[number] = 'on the page') => {
  const was = pageWith(where, blockWith(list, before))
  try {
    assertFactBindingsUnchanged(was, pageWith(where, blockWith(list, after)), bindingsOf(was))
    return null
  } catch (error) {
    return error
  }
}
const ran = (make: Case) => {
  const out = FACT_LISTS.flatMap((list) => {
    const lists = make(list)
    return lists ? [{ list, lists }] : []
  })
  expect(out.length).toBeGreaterThan(0)
  return out
}

it('finds the lists in the schemas, and the entries made up here are good ones', () => {
  expect(FACT_LISTS.map(({ name }) => name)).toEqual(
    expect.arrayContaining([
      'FactoryStats.items',
      'Faq.items',
      'Tabs.items',
      'CaseStudies.items',
      'CompanyTimeline.milestones',
      'ComparisonTable.rows',
      'FeatureStrip.items',
      'Catalog.items',
      'GlobalTrade.certificates',
    ]),
  )
  expect(FACT_LISTS.length).toBeGreaterThanOrEqual(15)
  for (const list of FACT_LISTS) {
    const { a, before } = three(list)
    expect(against(list, before), list.name).toEqual([])
    expect(factFieldsOf(a), list.name).toEqual([list.factFields[0]])
  }
})

describe('may be saved', () => {
  it.each(Object.entries(ACCEPTED))('%s', (_what, make) => {
    const faults: string[] = []
    for (const { list, lists } of ran(make)) {
      // what the merchant makes here is a page the schema takes too
      expect(against(list, lists.after), list.name).toEqual([])
      const error = judge(list, lists)
      if (error) faults.push(`${list.name}: ${(error as Error).message}`)
    }
    expect(faults).toEqual([])
  })

  it.each(['in columns', 'in a section'] as const)('the same %s', (where) => {
    const faults = Object.values(ACCEPTED).flatMap((make) =>
      ran(make).flatMap(({ list, lists }) => {
        const error = judge(list, lists, where)
        return error ? [`${list.name}: ${(error as Error).message}`] : []
      }),
    )
    expect([...new Set(faults)]).toEqual([])
  })
})

describe('is refused, naming the block and the setting', () => {
  const faultsOf = (make: Case, where: (typeof WHERE)[number]) =>
    ran(make).flatMap(({ list, lists }) => {
      const error = judge(list, lists, where)
      if (!error) return [`${list.name}: let through`]
      if (!(error instanceof AppError) || error.code !== 'validation_failed') return [`${list.name}: ${String(error)}`]
      return error.message.includes(BLOCK) && error.message.includes(list.key) ? [] : [`${list.name}: says ${error.message}`]
    })
  it.each(Object.entries(REFUSED))('%s', (_what, make) => {
    expect(faultsOf(make, 'on the page')).toEqual([])
  })
  it.each(['in columns', 'in a section'] as const)('the same %s', (where) => {
    expect(Object.values(REFUSED).flatMap((make) => faultsOf(make, where))).toEqual([])
  })
})

describe('what was protected before stays so', () => {
  const fact = { $fact: F1 }
  const text = (words: string) => ({ blocks: [{ type: 'p', children: [{ text: words }, fact] }] })
  /** Settings that are no list of entries: whole value before, and every change that is refused */
  const PLAIN: Record<string, [unknown, unknown[]]> = {
    'TextRow.text': [fact, ['Words', { $fact: F2 }, undefined]],
    'RichText.content': [text('Rated '), [text('Made '), { blocks: [] }]],
    'ArticleBody.content': [text('Rated '), [text('Made '), { blocks: [] }]],
    'AboutStory.summary': [fact, ['Words', { $fact: F2 }]],
    'AboutStory.story': [text('Since '), [text('From ')]],
    'StaticMap.address': [fact, ['Words', { $fact: F2 }]],
    'LegalDocument.body': [text('By law '), [text('By rule ')]],
    'Purchase.priceSummary': [fact, ['$1', { $fact: F2 }]],
    'Purchase.moq': [fact, ['1', { $fact: F2 }]],
    'Purchase.leadTime': [fact, ['1 day', { $fact: F2 }]],
    'Pricing.plan': [
      { kind: 'ladder', rows: [{ quantityLabel: '1-99', price: fact }] },
      [
        { kind: 'ladder', rows: [{ quantityLabel: '1-9', price: fact }] },
        { kind: 'ladder', rows: [{ quantityLabel: '1-99', price: { $fact: F2 } }] },
        { kind: 'ladder', rows: [] },
      ],
    ],
    'SpecTable.source': [
      { kind: 'rows', rows: [{ label: 'Size', value: fact }] },
      [
        { kind: 'rows', rows: [{ label: 'Width', value: fact }] },
        { kind: 'rows', rows: [{ label: 'Size', value: '9 m' }] },
      ],
    ],
    'CertificateWall.source': [
      { kind: 'facts', items: [fact] },
      [
        { kind: 'facts', items: [{ $fact: F2 }] },
        { kind: 'facts', items: [] },
      ],
    ],
    // an entry here is a row of cells without names
    'DataTable.rows': [[['Price', fact]], [[['Price', { $fact: F2 }]], [['Price', '$1']]]],
  }
  it('every other setting that may hold a fact is in this list', () => {
    expect(PLAIN_SETTINGS.map(({ name }) => name).sort()).toEqual(Object.keys(PLAIN).sort())
  })
  it.each(Object.entries(PLAIN))('%s', (name, [before, changes]) => {
    const [type, key] = name.split('.') as [string, string]
    const list = { def: defOf(type), key } as FactList
    expect(judge(list, { before, after: before })).toBeNull()
    for (const after of changes) {
      const error = judge(list, { before, after }) as AppError | null
      expect(error, JSON.stringify(after)).toMatchObject({ code: 'validation_failed' })
      expect(error?.message).toContain(BLOCK)
      expect(error?.message).toContain(key)
    }
  })

  it('a section with such a list may be deleted, moved into another one, and edited in its other settings', () => {
    const list = FACT_LISTS.find(({ name }) => name === 'Faq.items') as FactList
    const other = { type: 'TextRow', props: { id: 'other', text: 'Words' } }
    const part = blockWith(list, three(list).before)
    const before = pageWith('on the page', part, other)
    const check =
      (...args: Parameters<typeof pageWith>) =>
      () =>
        assertFactBindingsUnchanged(before, pageWith(...args), bindingsOf(before))
    expect(check('on the page', other)).not.toThrow()
    expect(check('on the page', other, part)).not.toThrow()
    expect(check('in columns', part, other)).not.toThrow()
    expect(check('on the page', { ...part, props: { ...part.props, title: 'Questions' } }, { ...other, props: { ...other.props, text: 'New' } })).not.toThrow()
  })

  it('moved into columns and changed in the same save, the fact is still looked after', () => {
    const list = FACT_LISTS.find(({ name }) => name === 'Faq.items') as FactList
    const before = pageWith('on the page', blockWith(list, three(list).before))
    const after = pageWith('in columns', blockWith(list, [claimed(list, 'Amber'), ...three(list).before.slice(1)]))
    expect(() => assertFactBindingsUnchanged(before, after, bindingsOf(before))).toThrow(AppError)
  })

  it('neither page is changed by the check', () => {
    const list = FACT_LISTS.find(({ name }) => name === 'CaseStudies.items') as FactList
    const { a, b, c, before } = three(list)
    const pages = [pageWith('on the page', blockWith(list, before)), pageWith('on the page', blockWith(list, [c, b, a]))] as const
    const copies = structuredClone(pages)
    try {
      assertFactBindingsUnchanged(pages[0], pages[1], bindingsOf(pages[0]))
    } catch {}
    expect(pages).toEqual(copies)
  })
})
