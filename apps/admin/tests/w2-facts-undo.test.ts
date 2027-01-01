// @vitest-environment happy-dom
// A list entry with a confirmed fact is deleted, the deletion is stored, and the merchant takes it back with Undo: that is stored
// too. The server finds by itself that the same list of the same page held this fact in this field in an earlier stored version,
// and lets it come back as often as it stood there then. An old version is no way around the rule for anything else. Also what is
// said when a fact stands in the way. Real save and publish on migrated tables (PGlite), real editor.
import type { PageData } from '@platform/sitespec'
import { act } from 'react'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const env = vi.hoisted(() => ({ session: { tenantId: '', userId: '' }, getDb: vi.fn(), propose: vi.fn(), publish: vi.fn(), ui: 'en' }))
vi.mock('@/server/db', () => ({ getDb: env.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => env.session, requireSession: async () => env.session }))
vi.mock('@/server/ai-proposer', async (original) => ({ ...(await original<object>()), proposeEditorAiEdit: env.propose }))
vi.mock('next-intl/server', () => ({ getLocale: async () => env.ui, getTranslations: async () => (key: string) => key }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }) }))
vi.mock('@/app/editor/publish-action', () => ({ publishReleaseAction: env.publish }))

import { saveDraftAction } from '@/app/editor/actions'
import { runPublishRelease } from '@/server/editor-publish'
import type { StorefrontPublishTarget } from '@/server/merchant-site-compile'
import { asPlatform, closeDb, db, eventually, newShop, openDb, openShop, type Shop, serveRoutes } from './c3-pr2299-review1-shop.ts'
import { click, closeEditor, loadParts, select, settle, store, typeInto } from './c3-pr2299-window.ts'
import * as canvasBox from './w2-canvas-box.ts'
import { HISTORY } from './w2-entries-hands.ts'
import { leave, nameOf, openRow, setting } from './w2-entries-kit.ts'
import { blockWith, type Entry, entry, FACT_LISTS, type FactList, reworded } from './w2-facts-kit.ts'
import { type FactShop, factShop } from './w2-facts-shop.ts'
import { cursor, defOf, type Field, fieldWith, insert, type Lang } from './w2-limits-kit.ts'

const listOf = (name: string) => FACT_LISTS.find((list) => list.name === name) as FactList
const STRIP = listOf('FeatureStrip.items')
/** A short text, a formatted answer, and results with a fact each */
const LISTS = [STRIP, listOf('Faq.items'), listOf('CaseStudies.items')]
const WORDS = ['Lit for 50 years', 'Made since 1987', 'Tested in 9 labs', 'Sold in 12 lands'] as const
const LANGS = ['en', 'zh-CN'] as const

beforeAll(async () => {
  env.getDb.mockResolvedValue(await openDb())
  await loadParts()
}, 120_000)
afterAll(closeDb)
beforeEach(async () => {
  env.ui = 'en'
  env.publish.mockReset()
  await serveRoutes()
})
afterEach(async () => {
  await closeEditor()
  vi.unstubAllGlobals()
})

type Four = [string, string, string, string]
type Make = (list: FactList, facts: Four) => Entry[]
/** Three entries with a fact each and one without */
const ALL: Make = (list, [one, two, three]) => [entry(list, 'Amber', one), entry(list, 'Birch', two), entry(list, 'Cedar'), entry(list, 'Dune', three)]
/** An entry with all its texts outside of the fact's field written anew */
const renamed = (list: FactList, from: string, to: string, fact: string) => reworded(entry(list, from, fact), from, to)
const without =
  (make: Make, ...places: number[]): Make =>
  (...args) =>
    make(...args).filter((_one, n) => !places.includes(n))

let count = 0
/** A shop whose home page starts with a heading and these lists, stored once the way the editor stores it */
async function shopWith(make: Make = ALL, lists = LISTS): Promise<FactShop> {
  const shop = await factShop(`undo-${++count}`, WORDS, (facts) => [
    { type: 'Heading', props: { ...structuredClone(defOf('Heading').defaults as object), text: 'Lamps', id: 'top' } },
    ...lists.map((list, n) => blockWith(list, make(list, [...facts] as Four), `list-${n}`)),
  ])
  env.session = shop.owner
  await store1(shop, (page) => page)
  return shop
}
const draft = async (shop: Shop) => {
  const [row] = await asPlatform<{ version: number; page: PageData }>(
    "SELECT draft_version AS version, draft_data #> '{locales,en}' AS page FROM page WHERE id = $1",
    [shop.pageId],
  )
  if (!row) throw new Error('no page')
  return row
}
const withEntries = (page: PageData, n: number, entries: Entry[]): PageData => {
  const next = structuredClone(page)
  ;(next.content[n + 1] as unknown as { props: { items: Entry[] } }).props.items = structuredClone(entries)
  return next
}
const save = async (shop: Shop, change: (page: PageData) => PageData, locale = 'en') => {
  const now = await draft(shop)
  return saveDraftAction(shop.pageId, locale, now.version, change(now.page))
}
/** A save that has to work, as a step on the way to what is tested */
async function store1(shop: Shop, change: (page: PageData) => PageData) {
  const done = await save(shop, change)
  if (!done.ok) throw new Error(`the step before could not be stored: ${JSON.stringify(done)}`)
}
const put = (shop: FactShop, n: number, make: Make) => (page: PageData) => withEntries(page, n, make(LISTS[n] as FactList, shop.facts as Four))
/** A stored version of a page that is only in the history, before the ones of `shopWith` */
const remember = (shop: Shop, pageId: string, version: number, locales: object) =>
  asPlatform("INSERT INTO page_version (tenant_id, page_id, version, data, author_type) VALUES ($1, $2, $3, $4::jsonb, 'SYSTEM')", [
    shop.owner.tenantId,
    pageId,
    version,
    JSON.stringify({ schemaVersion: 1, locales }),
  ])

describe('the server takes back', () => {
  const both: Make = (list, [one, two]) => [entry(list, 'Amber', one), entry(list, 'Birch', one), entry(list, 'Cedar', two), entry(list, 'Dune')]
  it.each<[string, Make, Make[]]>([
    ['a deleted entry with its fact', ALL, [without(ALL, 0), ALL]],
    ['two entries that were deleted one after the other, one by one', ALL, [without(ALL, 0), without(ALL, 0, 1), without(ALL, 0), ALL]],
    ['two entries at once', ALL, [without(ALL, 0), without(ALL, 0, 1), ALL]],
    ['one of two entries with the same fact', both, [without(both, 1), both]],
    ['both entries with the same fact', both, [without(both, 1), without(both, 0, 1), without(both, 1), both]],
    [
      'an entry whose other texts were changed just before it was deleted',
      ALL,
      [without(ALL, 0), (list, facts) => [renamed(list, 'Amber', 'Gold', facts[0]), ...without(ALL, 0)(list, facts)]],
    ],
    [
      'an entry, while the others get another order and new words',
      ALL,
      [
        without(ALL, 0),
        (list, [one, two, three]) => [entry(list, 'Dune', three), renamed(list, 'Birch', 'Hazel', two), entry(list, 'Amber', one), entry(list, 'Cedar')],
      ],
    ],
  ])('%s', async (_what, start, steps) => {
    const shop = await shopWith(start)
    for (const n of LISTS.keys())
      for (const [step, make] of steps.entries()) {
        const before = await draft(shop)
        expect(await save(shop, put(shop, n, make)), `${LISTS[n]?.name}, step ${step + 1}`).toEqual({ ok: true, draftVersion: before.version + 1 })
        expect((await draft(shop)).page).toEqual(put(shop, n, make)(before.page))
      }
  })

  it('the same request twice only once', async () => {
    const shop = await shopWith()
    await store1(shop, put(shop, 0, without(ALL, 0)))
    const before = await draft(shop)
    const back = put(shop, 0, ALL)(before.page)
    expect(await saveDraftAction(shop.pageId, 'en', before.version, back)).toMatchObject({ ok: true })
    expect(await saveDraftAction(shop.pageId, 'en', before.version, back)).toMatchObject({ ok: false, conflict: true })
    expect((await draft(shop)).version).toBe(before.version + 1)
  })
})

describe('an earlier version is no way around the rule', () => {
  const gone = without(ALL, 0)
  const moved = (to: Entry, from: Entry, list: FactList): Entry => ({ ...to, [list.factFields[0] as string]: from[list.factFields[0] as string] })
  it.each<[string, Make]>([
    [
      'the fact given to an entry that stood there without one',
      (list, facts) => {
        const [a, b, c, d] = ALL(list, facts) as [Entry, Entry, Entry, Entry]
        return [b, moved(c, a, list), d]
      },
    ],
    [
      'the fact given to an entry that has another one',
      (list, facts) => {
        const [a, b, c, d] = ALL(list, facts) as [Entry, Entry, Entry, Entry]
        return [moved(b, a, list), c, d]
      },
    ],
    [
      'the entry is back, but two facts have changed places',
      (list, facts) => {
        const [a, b, c, d] = ALL(list, facts) as [Entry, Entry, Entry, Entry]
        return [moved(a, b, list), moved(b, a, list), c, d]
      },
    ],
    [
      'the entry is back, but another fact became words',
      (list, facts) => {
        const [a, , c, d] = ALL(list, facts) as [Entry, Entry, Entry, Entry]
        return [a, entry(list, 'Birch'), c, d]
      },
    ],
    ['the entry is back twice', (list, facts) => [renamed(list, 'Amber', 'Gold', facts[0]), ...ALL(list, facts)]],
    ['the entry is back, and a fact that stayed is there twice', (list, facts) => [...ALL(list, facts), renamed(list, 'Birch', 'Gold', facts[1])]],
    ['the entry is back with a fact the list never held', (list, facts) => [entry(list, 'Amber', facts[3]), ...gone(list, facts)]],
  ])('%s', async (_what, make) => {
    const shop = await shopWith()
    for (const n of LISTS.keys()) await store1(shop, put(shop, n, gone))
    const before = await draft(shop)
    for (const n of LISTS.keys()) {
      expect(await save(shop, put(shop, n, make)), LISTS[n]?.name).toMatchObject({ ok: false, issues: [expect.stringMatching(/fact/i)] })
      expect(await draft(shop)).toEqual(before)
    }
  })

  it('the fact is back in its field, but the words beside it in that field are others', async () => {
    const shop = await shopWith()
    await store1(shop, put(shop, 1, gone))
    const before = await draft(shop)
    const back: Make = (list, facts) => [{ ...entry(list, 'Amber', facts[0]), answer: entry(list, 'Gold', facts[0]).answer }, ...gone(list, facts)]
    expect(await save(shop, put(shop, 1, back))).toMatchObject({ ok: false, issues: [expect.stringMatching(/fact/i)] })
    expect(await draft(shop)).toEqual(before)
  })

  it('three versions with one copy each do not add up to two copies', async () => {
    const shop = await shopWith()
    for (const make of [gone, ALL, gone] as Make[]) {
      const done = await save(shop, put(shop, 0, make))
      if (!done.ok) break
    }
    const before = await draft(shop)
    const twice: Make = (list, facts) => [renamed(list, 'Amber', 'Gold', facts[0]), ...ALL(list, facts)]
    expect(await save(shop, put(shop, 0, twice))).toMatchObject({ ok: false, issues: [expect.stringMatching(/fact/i)] })
    expect(await draft(shop)).toEqual(before)
  })

  /** The list holds its three facts; the fourth one stood only in the place that is tested */
  const added: Make = (list, facts) => [...ALL(list, facts), entry(list, 'Gold', facts[3])]
  const homeWith = async (shop: FactShop, n: number) => put(shop, n, added)((await draft(shop)).page)
  it('the control: a fact that stood in this very list of this page in an old version may come back', async () => {
    const shop = await shopWith()
    await remember(shop, shop.pageId, 2, { en: await homeWith(shop, 0) })
    expect(await save(shop, put(shop, 0, added))).toMatchObject({ ok: true })
  })
  it.each<[string, (shop: FactShop) => Promise<unknown>]>([
    ['another list of this page', async (shop) => remember(shop, shop.pageId, 2, { en: await homeWith(shop, 1) })],
    ['this page in another language', async (shop) => remember(shop, shop.pageId, 2, { en: (await draft(shop)).page, 'zh-CN': await homeWith(shop, 0) })],
    [
      'another page of this shop',
      async (shop) => {
        const [page] = await asPlatform<{ id: string }>(
          `INSERT INTO page (tenant_id, site_id, route, page_type) VALUES ($1, $2, '/other', 'CUSTOM') RETURNING id`,
          [shop.owner.tenantId, shop.siteId],
        )
        await remember(shop, page?.id as string, 1, { en: await homeWith(shop, 0) })
      },
    ],
    [
      'the home page of another shop',
      async (shop) => {
        const other = await newShop(`lender-${count}`)
        await asPlatform('UPDATE page SET draft_version = draft_version + 1 WHERE id = $1', [other.pageId])
        await remember(other, other.pageId, 2, { en: await homeWith(shop, 0) })
      },
    ],
    ['nothing but the page the browser sent', async () => undefined],
  ])('a fact that stood only in %s', async (_where, prepare) => {
    const shop = await shopWith()
    await prepare(shop)
    const before = await draft(shop)
    expect(await save(shop, put(shop, 0, added))).toMatchObject({ ok: false, issues: [expect.stringMatching(/fact/i)] })
    expect(await draft(shop)).toEqual(before)
  })

  it('a fact that has run out since does not come back with its entry', async () => {
    const shop = await shopWith()
    await store1(shop, put(shop, 0, gone))
    await asPlatform("UPDATE fact SET valid_until = '2020-01-01' WHERE id = $1", [shop.facts[0]])
    const before = await draft(shop)
    expect(await save(shop, put(shop, 0, ALL))).toMatchObject({ ok: false })
    expect(await draft(shop)).toEqual(before)
  })

  it('the history is only read when the ordinary check refuses', async () => {
    const shop = await shopWith()
    const asked: string[] = []
    const real = db
    env.getDb.mockResolvedValue(
      new Proxy(real, {
        get: (target, key) =>
          key !== 'asTenant'
            ? Reflect.get(target, key)
            : (ctx: never, run: (tx: { query: (...args: [string, unknown[]?]) => unknown }) => Promise<unknown>) =>
                target.asTenant(
                  ctx,
                  (tx) =>
                    run({
                      ...tx,
                      query: (...args) => {
                        asked.push(args[0])
                        return tx.query(...args)
                      },
                    }) as never,
                ),
      }),
    )
    try {
      const reads = () => asked.filter((sql) => /\bFROM\s+page_version\b/i.test(sql) && /\bdata\b/i.test(sql))
      const reworded: Make = (list, facts) => [renamed(list, 'Amber', 'Gold', facts[0]), ...gone(list, facts)]
      await store1(shop, put(shop, 0, reworded))
      await store1(shop, put(shop, 0, gone))
      expect(asked.length).toBeGreaterThan(0)
      expect(reads()).toEqual([])
      await store1(shop, put(shop, 0, ALL))
      expect(reads().length).toBeGreaterThan(0)
    } finally {
      env.getDb.mockResolvedValue(real)
    }
  })
})

// ---------------------------------------------------------------- the editor

const VIEWS = { easy: { view: 'easy', width: 1440 }, advanced: { view: 'advanced', width: 1440 } } as const
const SAID = '[role="alert"], [role="status"], [data-save-problem], [data-autosave-status], [data-sonner-toast], dialog, [role="dialog"]'
/** What the editor says now; a dialog that is not open says nothing */
const shown = () => [...document.querySelectorAll(SAID)].filter((one) => !one.closest('dialog:not([open])')).map((one) => one.textContent ?? '')
const button = (words: string) => [...document.querySelectorAll('button')].find((one) => one.textContent?.trim() === words)
const onPage = () => store().state.data.content[1]?.props.items
const remove = (number: number) =>
  click([...setting('items').querySelectorAll('[data-list-action="remove"]')].find((one) => nameOf(one).includes(`#${number}`)))
/** Undo as its button does it; Puck writes its history 250 ms after a change */
const undo = async () => {
  await settle(HISTORY)
  await leave()
  await act(async () => store().history.back())
  await settle()
}
const itemsOf = (page: PageData) => (page.content[1] as unknown as { props: { items: Entry[] } }).props.items
/** Until the save that runs by itself has stored these entries */
const storedAs = async (shop: Shop, wanted: unknown) => {
  const same = async () => JSON.stringify(sorted(itemsOf((await draft(shop)).page))) === JSON.stringify(sorted(wanted))
  await eventually(same, 'the save', 4_500).catch(() => {})
  const said = shown().filter((words) => /confirmed fact|not saved|failed/i.test(words))
  expect(sorted(itemsOf((await draft(shop)).page)), `stored by itself; the editor says: ${said.join(' | ')}`).toEqual(sorted(wanted))
}
const sorted = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(sorted)
    : value !== null && typeof value === 'object'
      ? Object.fromEntries(
          Object.entries(value)
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([key, inner]) => [key, sorted(inner)]),
        )
      : value

describe.each(['easy', 'advanced'] as const)('the %s editor', (view) => {
  const start = async (make: Make = ALL) => {
    const shop = await shopWith(make, [STRIP])
    const entries = make(STRIP, shop.facts as Four)
    await openShop(shop, {
      ...VIEWS[view],
      props: { uiLocale: 'en', factValues: Object.fromEntries(shop.facts.map((id, n) => [id, WORDS[n] as string])) } as never,
    })
    await select(1)
    return { shop, entries }
  }

  it('an entry with a fact is deleted, stored, brought back with Undo, stored again, and published', async () => {
    const files = new Map<string, string>()
    const { shop, entries } = await start()
    await remove(1)
    await storedAs(shop, entries.slice(1))
    await undo()
    expect(onPage()).toEqual(entries)
    await storedAs(shop, entries)
    await settle(100)
    expect(shown().filter((words) => /not saved|failed|confirmed fact/i.test(words))).toEqual([])

    env.publish.mockImplementation(async (data: unknown, locale: unknown, target: never) =>
      runPublishRelease(data, locale, {
        target,
        storefrontTarget: {
          siteEngine: {
            validatePlatformSubdomain: (label: string) => ({ allowed: true, normalizedLabel: label }),
            allocatePlatformSubdomain: (_tenant: string, label: string) => `${label}.sites.neutral-host.test`,
            publishStaticRelease: async (input: { releaseId: string; files: Record<string, { content: unknown }> }) => {
              for (const [path, file] of Object.entries(input.files)) files.set(path, String(file.content))
              return { storagePrefix: `releases/${input.releaseId}` }
            },
          },
        } as unknown as StorefrontPublishTarget,
      }),
    )
    await click(button('Publish'))
    await eventually(() => env.publish.mock.results.length > 0, 'publishing')
    expect(await env.publish.mock.results[0]?.value).toMatchObject({ ok: true })
    for (const words of ['Ambertitle', WORDS[0]]) expect(files.get('index.html')).toContain(words)
  })

  it('two entries are deleted one after the other and brought back one by one', async () => {
    const { shop, entries } = await start()
    await remove(1)
    await storedAs(shop, entries.slice(1))
    await remove(1)
    await storedAs(shop, entries.slice(2))
    await undo()
    await storedAs(shop, entries.slice(1))
    await undo()
    await storedAs(shop, entries)
    expect(onPage()).toEqual(entries)
  })

  // the server does not know which editor it was: once is enough for these two
  if (view === 'advanced') return

  it('one of two entries with the same fact is deleted and brought back', async () => {
    const { shop, entries } = await start((list, [one, two]) => [entry(list, 'Amber', one), entry(list, 'Birch', one), entry(list, 'Cedar', two)])
    await remove(2)
    await storedAs(shop, [entries[0], entries[2]])
    await undo()
    await storedAs(shop, entries)
  })

  it('an entry whose title was just changed, and that was deleted before the title was stored, comes back with the new title', async () => {
    const { shop, entries } = await start()
    for (const row of setting('items').querySelectorAll('[data-dnd-container] > div')) await openRow(row)
    const title = fieldWith('Ambertitle', setting('items')) as Field
    await cursor(title, 'all')
    await insert(title, 'Gold lamps')
    await settle(HISTORY)
    await leave()
    await remove(1)
    await storedAs(shop, entries.slice(1))
    await undo()
    await storedAs(shop, [{ ...entries[0], title: 'Gold lamps' }, ...entries.slice(1)])
  })
})

// ---------------------------------------------------------------- what is said

const FACT_SAID = { en: /confirmed fact/i, 'zh-CN': /已确认.{0,3}事实/ } as const
const wordsForFact =
  (shop: FactShop): Make =>
  (list, facts) => [entry(list, 'Amber'), ...without(ALL, 0)(list, facts.length ? facts : (shop.facts as Four))]
describe.each(LANGS)('the words, %s', (lang: Lang) => {
  const UNDO = lang === 'en' ? /\bundo\b/i : /撤销|撤回/
  const PRESS_SAVE = lang === 'en' ? /press save|save draft/i : /点.{0,3}保存草稿/

  it('a refused AI proposal changed nothing, so nobody is asked to undo anything', async () => {
    env.ui = lang
    const shop = await shopWith(ALL, [STRIP])
    env.propose.mockResolvedValue({
      ok: true,
      mode: 'sandbox',
      fallbackReason: 'missing_key',
      proposal: { ops: [{ op: 'replace', path: '/content/1/props/items/0/text', value: 'Lit for ever' }], summary: 'Done' },
    })
    await openShop(shop, { ...VIEWS.advanced, locale: lang, props: { uiLocale: lang } as never })
    await typeInto(document.querySelector('#ai-instruction') as HTMLInputElement, 'Make it better')
    await click(document.querySelector('#ai-instruction')?.closest('form')?.querySelector('button[type="submit"]'))
    const alerts = () => [...document.querySelectorAll('[role="alert"]')].map((one) => one.textContent ?? '').filter((words) => FACT_SAID[lang].test(words))
    await eventually(() => alerts().length > 0, 'the refusal')
    expect(alerts().join('\n')).not.toMatch(UNDO)
  })

  it.each(['by itself', 'by hand'] as const)('a save refused for a fact (%s) does not ask to press Save draft, which would not help', async (how) => {
    env.ui = lang
    const shop = await shopWith(ALL, [STRIP])
    const { page } = await draft(shop)
    await openShop(shop, { page: put(shop, 0, wordsForFact(shop))(page), ...VIEWS.easy, locale: lang, props: { uiLocale: lang } as never })
    const data = structuredClone(store().state.data.content[0]) as { props: Record<string, unknown> }
    data.props.text = 'Lamps for streets'
    await act(async () => store().dispatch({ type: 'replace', destinationIndex: 0, destinationZone: 'root:default-zone', data }))
    if (how === 'by hand') await click(button(lang === 'en' ? 'Save draft' : '保存草稿'))
    await eventually(() => shown().some((words) => FACT_SAID[lang].test(words)), 'the refusal', 6_000)
    await settle(100)
    expect(shown().filter((words) => PRESS_SAVE.test(words))).toEqual([])
    // it still says that the page is not saved
    expect(shown().join('\n')).toMatch(lang === 'en' ? /not saved|not be saved|cannot be saved/i : /没有保存|未保存|不能保存|无法保存/)
  })
})

describe('on the page, the note beside a fact', () => {
  afterEach(canvasBox.close)
  it.each(LANGS)('does not promise that the words in the field of the fact can be changed, %s', async (ui) => {
    const answer = { blocks: [{ type: 'p', children: [{ text: 'We employ ' }, { $fact: canvasBox.FACT }, { text: ' in the plant' }] }] }
    await canvasBox.open([canvasBox.make('Faq', 'faq', { items: [{ question: 'How many?', answer }] })], { ui })
    const words = canvasBox.canvas('faq').querySelector('.faq-answer p')
    await canvasBox.click(words)
    const told = canvasBox.notify.mock.calls.map(([one]) => String(one)).join('\n')
    expect(told).toMatch(FACT_SAID[ui])
    // "the other texts of a list" takes in the words that were clicked; "the other fields of the entry" does not
    const sentences = told.split(/[.。\n]/).filter((one) => (ui === 'en' ? /can be (changed|edited)/i : /可以.{0,12}(改|编辑)/).test(one))
    for (const one of sentences) expect(one).toMatch(ui === 'en' ? /\bfields?\b/i : /字段|栏/)
  })
})
