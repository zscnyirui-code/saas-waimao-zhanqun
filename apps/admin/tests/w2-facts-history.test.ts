// @vitest-environment happy-dom
// Two decisions about list entries with confirmed facts. A list that is the same as this very list in one stored version of this
// page is taken, so that several steps of Undo in one save work. The AI may write a whole list anew while every fact stays in it,
// and never profits from what an earlier version held. Looking back is cheap, however long the history of a page is. Real save on migrated tables (PGlite), real editor; only the model is replaced.
import type { PageData } from '@platform/sitespec'
import { act } from 'react'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const env = vi.hoisted(() => ({ session: { tenantId: '', userId: '' }, getDb: vi.fn(), propose: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: env.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => env.session, requireSession: async () => env.session }))
vi.mock('@/server/ai-proposer', async (original) => ({ ...(await original<object>()), proposeEditorAiEdit: env.propose }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en', getTranslations: async () => (key: string) => key }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }) }))
vi.mock('@/app/editor/publish-action', () => ({ publishReleaseAction: vi.fn() }))

import { aiProposeAction, saveDraftAction } from '@/app/editor/actions'
import { asPlatform, closeDb, db, eventually, openDb, openShop, type Shop, serveRoutes } from './c3-pr2299-review1-shop.ts'
import { click, closeEditor, loadParts, select, settle, store } from './c3-pr2299-window.ts'
import { HISTORY } from './w2-entries-hands.ts'
import { leave, nameOf, setting } from './w2-entries-kit.ts'
import { blockWith, type Entry, entry, FACT_LISTS, type FactList, reworded } from './w2-facts-kit.ts'
import { type FactShop, factShop } from './w2-facts-shop.ts'
import { cursor, fieldWith, insert } from './w2-limits-kit.ts'

const LISTS = ['FeatureStrip.items', 'Faq.items'].map((name) => FACT_LISTS.find((list) => list.name === name) as FactList)
const titleOf = (list: FactList) => (list.def.type === 'Faq' ? 'question' : 'title')
/** The titles of the two entries with a fact, one letter longer */
const nearly = (list: FactList) => [`Amber${titleOf(list)}s`, `Birch${titleOf(list)}s`] as const

beforeAll(async () => {
  env.getDb.mockResolvedValue(await openDb())
  await loadParts()
}, 120_000)
afterAll(closeDb)
beforeEach(serveRoutes)
afterEach(async () => {
  await closeEditor()
  vi.unstubAllGlobals()
})

const REFUSED = { ok: false, issues: [expect.stringMatching(/fact/i)] }
/** Two entries with a fact, then one without */
const start = (list: FactList, { facts }: FactShop): [Entry, Entry, Entry] => [
  entry(list, 'Amber', facts[0] as string),
  entry(list, 'Birch', facts[1] as string),
  entry(list, 'Cedar'),
]
const draft = async (shop: Shop) => {
  const [row] = await asPlatform<{ version: number; page: PageData }>(
    "SELECT draft_version AS version, draft_data #> '{locales,en}' AS page FROM page WHERE id = $1",
    [shop.pageId],
  )
  if (!row) throw new Error('no page')
  return row
}
const itemsOf = (page: PageData, n: number) => (page.content[n] as unknown as { props: { items: Entry[] } }).props.items
const withItems = (page: PageData, n: number, items: Entry[]) => {
  const next = structuredClone(page)
  ;(next.content[n] as unknown as { props: { items: Entry[] } }).props.items = items
  return next
}
const save = async (shop: Shop, n: number, items: Entry[]) => {
  const now = await draft(shop)
  return saveDraftAction(shop.pageId, 'en', now.version, withItems(now.page, n, items))
}
let count = 0
/** The two lists on the home page, stored once the way the editor stores them */
async function newFactShop() {
  const shop = await factShop(`history-${++count}`, ['Lit for 50 years', 'Made since 1987'] as const, (facts) =>
    LISTS.map((list, n) => blockWith(list, start(list, { facts } as unknown as FactShop), `list-${n}`)),
  )
  env.session = shop.owner
  expect(await save(shop, 0, start(LISTS[0] as FactList, shop))).toMatchObject({ ok: true })
  return shop
}
/** The first entry is gone, and the one without a fact now has its title: both stored */
async function goneAndRenamed(shop: FactShop, n: number) {
  const list = LISTS[n] as FactList
  const [a, b, c] = start(list, shop)
  expect(await save(shop, n, [b, c])).toMatchObject({ ok: true })
  expect(await save(shop, n, [b, { ...c, [titleOf(list)]: a[titleOf(list)] }])).toMatchObject({ ok: true })
}

describe('a list as it stood in one stored version', () => {
  it('is taken as a whole, although a title goes from an entry without a fact to one with it', async () => {
    const shop = await newFactShop()
    for (const [n, list] of LISTS.entries()) {
      await goneAndRenamed(shop, n)
      expect(await save(shop, n, start(list, shop)), list.name).toMatchObject({ ok: true })
      expect(itemsOf((await draft(shop)).page, n)).toEqual(start(list, shop))
    }
  })

  it('is not taken with anything else in it, nor put together from two versions', async () => {
    const shop = await newFactShop()
    for (const [n, list] of LISTS.entries()) {
      await goneAndRenamed(shop, n)
      const before = await draft(shop)
      const [a, b, c] = start(list, shop)
      for (const items of [
        [a, b, { ...c, [titleOf(list)]: 'Said anew' }],
        [a, b],
        [a, { ...b, [titleOf(list)]: 'Said anew' }, c],
      ]) {
        expect(await save(shop, n, items), list.name).toMatchObject({ ok: false, issues: [expect.stringMatching(/fact/i)] })
        expect(await draft(shop)).toEqual(before)
      }
    }
  })

  it('the easy editor: two quick steps of Undo, stored in one save', async () => {
    const shop = await newFactShop()
    const list = LISTS[0] as FactList
    const [a, b, c] = start(list, shop)
    const stored = async (wanted: Entry[]) => {
      const same = async () => {
        const now = itemsOf((await draft(shop)).page, 0)
        return now.length === wanted.length && now.every((one, at) => one.title === wanted[at]?.title)
      }
      await eventually(same, 'the save', 4_500).catch(() => {})
      expect(itemsOf((await draft(shop)).page, 0)).toEqual(wanted)
    }
    await openShop(shop)
    await select(0)
    await click([...setting('items').querySelectorAll('[data-list-action="remove"]')].find((one) => nameOf(one).includes('#1')))
    await stored([b, c])
    const title = fieldWith('Cedartitle', setting('items'))
    await cursor(title, 'all')
    await insert(title, 'Ambertitle')
    await settle(HISTORY)
    await leave()
    await stored([b, { ...c, title: 'Ambertitle' }])
    const { version } = await draft(shop)
    await settle(HISTORY)
    for (let step = 0; step < 2; step++) {
      await act(async () => store().history.back())
      await settle()
    }
    expect(store().state.data.content[0]?.props.items).toEqual([a, b, c])
    await stored([a, b, c])
    expect((await draft(shop)).version).toBe(version + 1)
  })
})

describe('looking back costs little, also on a page with many large versions', () => {
  const MANY = 40
  const LARGE = 700_000
  const PAD = `repeat('Lamp words ', ${Math.ceil(LARGE / 11)})`
  /** What was read of the stored versions: one entry for each question to the database */
  const reads: { rows: number; bytes: number }[] = []
  const bytesRead = () => reads.reduce((sum, { bytes }) => sum + bytes, 0)
  const rowsRead = () => reads.reduce((sum, { rows }) => sum + rows, 0)
  beforeEach(() => {
    reads.length = 0
    type Query = (sql: string, params?: unknown[]) => Promise<{ rows: unknown[] }>
    const watched = (tx: { query: Query }) => ({
      ...tx,
      query: async (...args: Parameters<Query>) => {
        const answer = await tx.query(...args)
        if (/^\s*(select|with)\b/i.test(args[0]) && /\bpage_version\b/i.test(args[0]) && /\bdata\b/i.test(args[0]))
          reads.push({ rows: answer.rows.length, bytes: JSON.stringify(answer.rows).length })
        return answer
      },
    })
    env.getDb.mockResolvedValue(
      new Proxy(db, {
        get: (target, key) =>
          key === 'asTenant'
            ? (ctx: never, run: (tx: never) => Promise<unknown>) => target.asTenant(ctx, (tx) => run(watched(tx as never) as never))
            : Reflect.get(target, key),
      }),
    )
  })
  afterEach(() => {
    env.getDb.mockResolvedValue(db)
  })

  /** Many stored versions, each the draft with a large part of its own: another section, or the list itself */
  async function withHistory(shop: Shop, where: 'another section' | 'the list') {
    const large =
      where === 'another section'
        ? `jsonb_set(draft_data, '{locales,en,content}', (draft_data #> '{locales,en,content}') || jsonb_build_array(jsonb_build_object('type', 'TextRow', 'props', jsonb_build_object('id', 'large', 'text', ${PAD}))))`
        : `jsonb_set(draft_data, '{locales,en,content,0,props,items,2,title}', to_jsonb(${PAD}))`
    await asPlatform(`DO $$ BEGIN FOR n IN 1..${MANY} LOOP
      UPDATE page SET draft_version = draft_version + 1 WHERE id = '${shop.pageId}';
      INSERT INTO page_version (tenant_id, page_id, version, data, author_type) SELECT tenant_id, id, draft_version, ${large}, 'SYSTEM' FROM page WHERE id = '${shop.pageId}';
    END LOOP; END $$`)
    const [stored] = await asPlatform<{ count: number; bytes: number }>(
      'SELECT count(*)::int AS count, sum(length(data::text))::int AS bytes FROM page_version WHERE page_id = $1',
      [shop.pageId],
    )
    expect(stored?.count).toBeGreaterThanOrEqual(MANY)
    expect(stored?.bytes).toBeGreaterThan(MANY * LARGE)
    return stored as { count: number; bytes: number }
  }
  const strip = LISTS[0] as FactList

  it('a fact that was exchanged, overwritten or handed on is refused without looking back', async () => {
    const shop = await newFactShop()
    await withHistory(shop, 'another section')
    for (const [n, list] of LISTS.entries()) {
      const [a, b, c] = start(list, shop)
      const field = list.factFields[0] as string
      const title = titleOf(list)
      for (const [what, items] of Object.entries({
        exchanged: [{ ...a, [field]: b[field] }, { ...b, [field]: a[field] }, c],
        overwritten: [{ ...a, [field]: entry(list, 'Gold')[field] }, b, c],
        'overwritten, in another order': [c, b, { ...a, [field]: entry(list, 'Gold')[field] }],
        'handed on': [{ ...a, [field]: entry(list, 'Gold')[field] }, b, { ...c, [field]: a[field] }],
        'titles exchanged': [{ ...a, [title]: c[title] }, b, { ...c, [title]: a[title] }],
      })) {
        reads.length = 0
        expect(await save(shop, n, items), `${list.name} ${what}`).toMatchObject(REFUSED)
        expect(reads, `${list.name} ${what}`).toEqual([])
      }
    }
  })

  it('a fact that stands there more often than in the draft: only the list is read, not the pages', async () => {
    const shop = await newFactShop()
    await withHistory(shop, 'another section')
    const [a, b, c] = start(strip, shop)
    reads.length = 0
    expect(await save(shop, 0, [a, b, c, reworded(a, 'Amber', 'Gold')])).toMatchObject(REFUSED)
    expect(rowsRead()).toBeGreaterThan(0)
    // all the lists together are smaller than one of the pages
    expect(bytesRead()).toBeLessThan(LARGE)
  })

  it('large lists: it gives up long before it has read them all, and the refusal stands', async () => {
    const shop = await newFactShop()
    const stored = await withHistory(shop, 'the list')
    const [a, b, c] = start(strip, shop)
    const before = await draft(shop)
    reads.length = 0
    expect(await save(shop, 0, [a, b, c, reworded(a, 'Amber', 'Gold')])).toMatchObject(REFUSED)
    expect(rowsRead()).toBeGreaterThan(0)
    expect(rowsRead()).toBeLessThan(stored.count)
    expect(bytesRead()).toBeLessThan(stored.bytes / 2)
    // one version at a time, so that no single answer holds the server up
    expect(Math.max(...reads.map(({ rows }) => rows))).toBe(1)
    expect(await draft(shop)).toEqual(before)
  })

  it.each(['another section', 'the list'] as const)(
    'an entry that was just deleted comes back after the newest versions were read (large: %s)',
    async (where) => {
      const shop = await newFactShop()
      await withHistory(shop, where)
      const [a, b, c] = start(strip, shop)
      const again = { ...c, title: 'Said anew' }
      expect(await save(shop, 0, [a, b, again])).toMatchObject({ ok: true })
      expect(await save(shop, 0, [b, again])).toMatchObject({ ok: true })
      expect(reads).toEqual([])
      expect(await save(shop, 0, [a, b, again])).toMatchObject({ ok: true })
      expect(itemsOf((await draft(shop)).page, 0)).toEqual([a, b, again])
      // the one that is the draft, and the one before it
      expect(rowsRead()).toBeGreaterThan(0)
      expect(rowsRead()).toBeLessThanOrEqual(2)
      expect(bytesRead()).toBeLessThan(LARGE)
    },
  )

  it('two steps back at once: it looks on until it finds the whole list', async () => {
    const shop = await newFactShop()
    await withHistory(shop, 'another section')
    await goneAndRenamed(shop, 0)
    reads.length = 0
    expect(await save(shop, 0, start(strip, shop))).toMatchObject({ ok: true })
    expect(rowsRead()).toBeGreaterThan(0)
    expect(rowsRead()).toBeLessThanOrEqual(3)
    expect(bytesRead()).toBeLessThan(LARGE)
  })

  // The row of the page is locked while it looks back, so the number of versions has an end of its own, however small they are.
  const SMALL = 260
  const NEWEST = 200
  /** Small stored versions, of which only one has the whole list: that many versions back, the newest being 1 */
  async function withSmallHistory(shop: FactShop, kind: 'without the list' | 'with a small list', back: number) {
    await goneAndRenamed(shop, 0)
    const content = kind === 'without the list' ? "'[]'::jsonb" : "draft_data #> '{locales,en,content}'"
    const list = JSON.stringify(start(strip, shop)).replaceAll("'", "''")
    await asPlatform(`DO $$ BEGIN FOR n IN REVERSE ${SMALL}..1 LOOP
      UPDATE page SET draft_version = draft_version + 1 WHERE id = '${shop.pageId}';
      INSERT INTO page_version (tenant_id, page_id, version, data, author_type)
        SELECT tenant_id, id, draft_version, CASE WHEN n = ${back} THEN jsonb_set(draft_data, '{locales,en,content,0,props,items}', '${list}'::jsonb)
          ELSE jsonb_set(draft_data, '{locales,en,content}', ${content}) END, 'SYSTEM' FROM page WHERE id = '${shop.pageId}';
    END LOOP; END $$`)
    reads.length = 0
  }
  it(`two lists in one save: refused after no more than ${NEWEST} reads in all`, async () => {
    const shop = await newFactShop()
    await goneAndRenamed(shop, 1)
    await withSmallHistory(shop, 'with a small list', 150)
    const before = await draft(shop)
    const faq = LISTS[1] as FactList
    const [a, b, c] = start(faq, shop)
    const page = withItems(withItems(before.page, 0, start(strip, shop)), 1, [reworded(a, 'Amber', 'Gold'), b, c])
    expect(await saveDraftAction(shop.pageId, 'en', before.version, page)).toMatchObject(REFUSED)
    expect(await draft(shop)).toEqual(before)
    expect(rowsRead()).toBeGreaterThan(0)
    expect(rowsRead()).toBeLessThanOrEqual(NEWEST)
  })

  describe.each(['without the list', 'with a small list'] as const)('many small versions %s', (kind) => {
    it(`a list from within the newest ${NEWEST} versions still comes back`, async () => {
      const shop = await newFactShop()
      await withSmallHistory(shop, kind, NEWEST - 2)
      expect(await save(shop, 0, start(strip, shop))).toMatchObject({ ok: true })
      expect(itemsOf((await draft(shop)).page, 0)).toEqual(start(strip, shop))
      expect(rowsRead()).toBeLessThanOrEqual(NEWEST)
    })

    it(`a list from further back is refused, after no more than ${NEWEST} reads`, async () => {
      const shop = await newFactShop()
      await withSmallHistory(shop, kind, NEWEST + 2)
      const before = await draft(shop)
      expect.soft(await save(shop, 0, start(strip, shop))).toMatchObject(REFUSED)
      expect.soft(await draft(shop)).toEqual(before)
      expect(rowsRead()).toBeGreaterThan(0)
      expect.soft(rowsRead()).toBeLessThanOrEqual(NEWEST)
      expect.soft(reads.length).toBeLessThanOrEqual(NEWEST)
    })

    it(`a list that no version has is refused, after no more than ${NEWEST} reads`, async () => {
      const shop = await newFactShop()
      await withSmallHistory(shop, kind, SMALL)
      const before = await draft(shop)
      const [a, b, c] = start(strip, shop)
      expect(await save(shop, 0, [reworded(a, 'Amber', 'Gold'), b, c])).toMatchObject(REFUSED)
      expect(await draft(shop)).toEqual(before)
      expect(rowsRead()).toBeGreaterThan(0)
      expect.soft(rowsRead()).toBeLessThanOrEqual(NEWEST)
      expect.soft(reads.length).toBeLessThanOrEqual(NEWEST)
    })
  })
})

describe('the AI', () => {
  const ask = async (shop: Shop, page: PageData, ops: object[]) => {
    env.propose.mockResolvedValue({ ok: true, mode: 'sandbox', fallbackReason: 'missing_key', proposal: { ops, summary: 'Done' } })
    return aiProposeAction(page, 'Make it better', 'en', shop.pageId)
  }
  const whole = (n: number, value: Entry[]) => [{ op: 'replace', path: `/content/${n}/props/items`, value }]

  // A whole list does not say which entry became which. So either the entries with a fact keep their order, and their texts are
  // free, or those that change places keep their texts. New texts and a new place together need a real move.
  type Whole = (list: FactList, entries: [Entry, Entry, Entry]) => Entry[]
  const titled = (list: FactList, one: Entry, title: string): Entry => ({ ...one, [titleOf(list)]: title })
  it.each<[string, Whole]>([
    ['in another order', (_list, [a, b, c]) => [b, c, a]],
    ['in the same order with new titles', (list, [a, b, c]) => [titled(list, a, 'Said anew'), titled(list, b, 'Another one'), titled(list, c, 'A third')]],
    ['in the same order with titles that differ by one letter', (list, [a, b, c]) => [titled(list, a, nearly(list)[0]), titled(list, b, nearly(list)[1]), c]],
    [
      'with every other text new and a new entry between them',
      (list, [a, b, c]) => [reworded(a, 'Amber', 'Gold'), entry(list, 'Dune'), reworded(b, 'Birch', 'Hazel'), reworded(c, 'Cedar', 'Iris')],
    ],
    ['with a new title for an entry without a fact, while those with one change places', (list, [a, b, c]) => [b, titled(list, c, 'Said anew'), a]],
  ])('may write a whole list %s', async (_what, make) => {
    const shop = await newFactShop()
    const before = await draft(shop)
    for (const [n, list] of LISTS.entries()) {
      const wanted = make(list, start(list, shop))
      const answer = await ask(shop, before.page, whole(n, wanted))
      expect(answer, list.name).toMatchObject({ ok: true })
      if (answer.ok) expect(itemsOf(answer.data as unknown as PageData, n)).toEqual(wanted)
    }
    expect(await draft(shop)).toEqual(before)
  })
  it.each<[string, Whole]>([
    ['without one of the facts', (list, [a, , c]) => [titled(list, a, 'Said anew'), c]],
    [
      'with two facts exchanged',
      (list, [a, b, c]) => {
        const field = list.factFields[0] as string
        return [{ ...a, [field]: b[field] }, { ...b, [field]: a[field] }, c]
      },
    ],
    [
      'with two facts exchanged and both titles one letter off',
      (list, [a, b, c]) => {
        const field = list.factFields[0] as string
        const [first, second] = nearly(list)
        return [titled(list, { ...a, [field]: b[field] }, first), titled(list, { ...b, [field]: a[field] }, second), c]
      },
    ],
    ['in another order with new titles for both entries with a fact', (list, [a, b, c]) => [titled(list, b, 'Said anew'), c, titled(list, a, 'Another one')]],
    ['in another order with a new title for the first of them', (list, [a, b, c]) => [b, titled(list, a, 'Said anew'), c]],
    ['in another order with a new title for the second of them', (list, [a, b, c]) => [titled(list, b, 'Said anew'), a, c]],
  ])('may not write a whole list %s', async (_what, make) => {
    const shop = await newFactShop()
    const before = await draft(shop)
    for (const [n, list] of LISTS.entries()) expect(await ask(shop, before.page, whole(n, make(list, start(list, shop)))), list.name).toMatchObject(REFUSED)
    expect(await draft(shop)).toEqual(before)
  })

  it('cannot bring back a fact that an earlier version held, not even with the very list of that version', async () => {
    const shop = await newFactShop()
    for (const [n, list] of LISTS.entries()) {
      const [a, b, c] = start(list, shop)
      expect(await save(shop, n, [b, c])).toMatchObject({ ok: true })
      const before = await draft(shop)
      expect(await ask(shop, before.page, [{ op: 'add', path: `/content/${n}/props/items/0`, value: a }]), list.name).toMatchObject(REFUSED)
      expect(await ask(shop, before.page, whole(n, [a, b, c])), list.name).toMatchObject(REFUSED)
      expect(await draft(shop)).toEqual(before)
      // the merchant may
      expect(await save(shop, n, [a, b, c]), list.name).toMatchObject({ ok: true })
    }
  })

  const at = (n: number, rest: string) => `/content/${n}/props/items/${rest}`
  const replace = (n: number, rest: string, value: unknown) => ({ op: 'replace', path: at(n, rest), value })
  /** The two entries with a fact get these titles, where they stand */
  const titles = (n: number, list: FactList, first: string, second: string) => [
    replace(n, `0/${titleOf(list)}`, first),
    replace(n, `1/${titleOf(list)}`, second),
  ]
  type Ops = (n: number, list: FactList, entries: [Entry, Entry, Entry]) => object[]
  const exchanged: Ops = (n, list, [a, b]) => {
    const field = list.factFields[0] as string
    return [replace(n, `0/${field}`, b[field]), replace(n, `1/${field}`, a[field])]
  }
  it.each<[string, Ops]>([
    ['and changes both titles by one letter', (n, list, all) => [...exchanged(n, list, all), ...titles(n, list, ...nearly(list))]],
    ['and changes the titles first', (n, list, all) => [...titles(n, list, ...nearly(list)), ...exchanged(n, list, all)]],
    ['and writes both titles anew', (n, list, all) => [...exchanged(n, list, all), ...titles(n, list, 'Said anew', 'Another one')]],
    [
      'by writing both entries anew',
      (n, list, [a, b]) => {
        const field = list.factFields[0] as string
        const [first, second] = nearly(list)
        return [replace(n, '0', { ...a, [titleOf(list)]: first, [field]: b[field] }), replace(n, '1', { ...b, [titleOf(list)]: second, [field]: a[field] })]
      },
    ],
    [
      'and moves an entry as well',
      (n, list, all) => [...exchanged(n, list, all), ...titles(n, list, ...nearly(list)), { op: 'move', from: at(n, '0'), path: at(n, '2') }],
    ],
  ])('may not exchange the facts of two entries %s', async (_what, ops) => {
    const shop = await newFactShop()
    const before = await draft(shop)
    for (const [n, list] of LISTS.entries()) expect(await ask(shop, before.page, ops(n, list, start(list, shop))), list.name).toMatchObject(REFUSED)
    expect(await draft(shop)).toEqual(before)
  })

  it('may move entries and write their titles anew, by one letter or altogether, in any sequence', async () => {
    const shop = await newFactShop()
    const before = await draft(shop)
    const move = (n: number, from: number, to: number) => ({ op: 'move', from: at(n, String(from)), path: at(n, String(to)) })
    for (const [n, list] of LISTS.entries()) {
      const [a, b, c] = start(list, shop)
      const title = titleOf(list)
      for (const [first, second] of [nearly(list), ['Said anew', 'Another one']] as const) {
        const wanted = [{ ...b, [title]: second }, { ...a, [title]: first }, c]
        for (const ops of [
          [...titles(n, list, first, second), move(n, 0, 1)],
          [move(n, 0, 1), ...titles(n, list, second, first)],
          [replace(n, `0/${title}`, first), move(n, 1, 0), replace(n, `0/${title}`, second)],
        ]) {
          const answer = await ask(shop, before.page, ops)
          expect(answer, list.name).toMatchObject({ ok: true })
          if (answer.ok) expect(itemsOf(answer.data as unknown as PageData, n)).toEqual(wanted)
        }
      }
    }
    expect(await draft(shop)).toEqual(before)
  })
})
