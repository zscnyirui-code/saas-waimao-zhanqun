// Lists whose entries hold confirmed facts, through the real save, AI edit, preview and publish on migrated tables (PGlite, in the
// process). Only the signed-in member, the database handle, the model's answer and the place where files go are supplied here.
import type { PageData } from '@platform/sitespec'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const env = vi.hoisted(() => ({ session: { tenantId: '', userId: '' }, getDb: vi.fn(), propose: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: env.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => env.session, requireSession: async () => env.session }))
vi.mock('@/server/ai-proposer', async (original) => ({ ...(await original<object>()), proposeEditorAiEdit: env.propose }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en', getTranslations: async () => (key: string) => key }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }) }))

import { aiProposeAction, previewAction, saveDraftAction } from '@/app/editor/actions'
import { preflightEditorPublish, runPublishRelease } from '@/server/editor-publish'
import type { StorefrontPublishTarget } from '@/server/merchant-site-compile'
import { asPlatform, closeDb, newShop, openDb, type Shop } from './c3-pr2299-review1-shop.ts'
import { blockWith, type Entry, entry, FACT_LISTS, type FactList } from './w2-facts-kit.ts'
import { type FactShop, factShop, seedFact } from './w2-facts-shop.ts'

const listOf = (name: string) => FACT_LISTS.find((list) => list.name === name) as FactList
/** A short text, a formatted answer, and results with a fact each */
const LISTS = ['FeatureStrip.items', 'Faq.items', 'CaseStudies.items'].map(listOf)
const WORDS = ['Lit for 50 years', 'Made since 1987'] as const

let shop: FactShop
beforeAll(async () => {
  env.getDb.mockResolvedValue(await openDb())
}, 120_000)
afterAll(closeDb)
/** A shop of its own for each test: two facts, and a page that starts with the three lists */
let count = 0
beforeEach(async () => {
  shop = await factShop(`facts-${++count}`, WORDS, ([one, two]) =>
    LISTS.map((list, n) => blockWith(list, [entry(list, 'Amber', one), entry(list, 'Birch', two), entry(list, 'Cedar')], `list-${n}`)),
  )
  env.session = shop.owner
})

const stored = async (of: Shop = shop) => {
  const [row] = await asPlatform<{ version: number; page: PageData }>(
    "SELECT draft_version AS version, draft_data #> '{locales,en}' AS page FROM page WHERE id = $1",
    [of.pageId],
  )
  if (!row) throw new Error('no page')
  return row
}
const entriesOf = (page: unknown, n: number) => (page as { content: { props: { items: Entry[] } }[] }).content[n]?.props.items as Entry[]
type Change = (items: Entry[], list: FactList) => Entry[]
const changed = (page: PageData, change: Change, lists = [0, 1, 2]): PageData => {
  const next = structuredClone(page)
  for (const n of lists) {
    const props = (next.content[n] as unknown as { props: { items: Entry[] } }).props
    props.items = change(props.items, LISTS[n] as FactList)
  }
  return next
}
const wordsOf = (list: FactList) => (list.def.type === 'Faq' ? 'question' : 'title')
const factOf = (list: FactList) => list.factFields[0] as string
const words = (list: FactList) => entry(list, 'Typed')[factOf(list)]

const ALLOWED: Record<string, Change> = {
  'the other words of every entry': (items, list) => items.map((one, n) => ({ ...one, [wordsOf(list)]: `Said anew ${n}` })),
  'another order with new words': (items, list) => [...items].reverse().map((one, n) => ({ ...one, [wordsOf(list)]: `Said anew ${n}` })),
  'an entry with a fact deleted, and the others edited': (items, list) => items.slice(1).map((one, n) => ({ ...one, [wordsOf(list)]: `Said anew ${n}` })),
}
const REFUSED: Record<string, Change> = {
  'words for the fact': ([a, ...rest], list) => [{ ...a, [factOf(list)]: words(list) }, ...rest],
  'the facts of two entries exchanged': ([a, b, c], list) => [
    { ...a, [factOf(list)]: b?.[factOf(list)] },
    { ...b, [factOf(list)]: a?.[factOf(list)] },
    c as Entry,
  ],
  'a second copy of the fact in an entry that had none': ([a, b, c], list) => [a as Entry, b as Entry, { ...c, [factOf(list)]: a?.[factOf(list)] }],
  'another order, and words for the fact': ([a, b, c], list) => [c as Entry, { ...a, [factOf(list)]: words(list) }, b as Entry],
}

describe('save', () => {
  it.each(Object.entries(ALLOWED))('stores %s, once', async (_what, change) => {
    const before = await stored()
    const next = changed(before.page, change)
    expect(await saveDraftAction(shop.pageId, 'en', before.version, next)).toEqual({ ok: true, draftVersion: before.version + 1 })
    expect((await stored()).page).toEqual(JSON.parse(JSON.stringify(next)))
    // the same request a second time adds nothing
    expect(await saveDraftAction(shop.pageId, 'en', before.version, next)).toMatchObject({ ok: false, conflict: true })
    expect((await stored()).version).toBe(before.version + 1)
  })

  it.each(Object.entries(REFUSED))('refuses %s, and keeps the draft', async (_what, change) => {
    const before = await stored()
    for (const n of LISTS.keys()) {
      const answer = await saveDraftAction(shop.pageId, 'en', before.version, changed(before.page, change, [n]))
      expect(answer).toMatchObject({ ok: false, issues: [expect.stringMatching(/fact/i)] })
      expect(await stored()).toEqual(before)
    }
  })

  it('a refused change takes a good one in the same save with it', async () => {
    const before = await stored()
    const next = changed(changed(before.page, ALLOWED['the other words of every entry'] as Change, [0]), REFUSED['words for the fact'] as Change, [1])
    expect(await saveDraftAction(shop.pageId, 'en', before.version, next)).toMatchObject({ ok: false })
    expect(await stored()).toEqual(before)
  })

  it('another shop can neither change the list nor lend its fact to it', async () => {
    const before = await stored()
    const other = await newShop(`other-${count}`)
    const theirs = await seedFact(await env.getDb(), other.owner, 'Secret of the other shop')
    const lent = changed(before.page, (items, list) => [{ ...entry(list, 'Amber', theirs) }, ...items.slice(1)], [0])
    expect(await saveDraftAction(shop.pageId, 'en', before.version, lent)).toMatchObject({ ok: false })
    // as an entry of its own, beside the three that stay
    const added = changed(before.page, (items, list) => [...items, entry(list, 'Dune', theirs)], [0])
    expect(await saveDraftAction(shop.pageId, 'en', before.version, added)).toMatchObject({ ok: false })
    env.session = other.owner
    const good = changed(before.page, ALLOWED['the other words of every entry'] as Change)
    expect(await saveDraftAction(shop.pageId, 'en', before.version, good)).toEqual({ ok: false, issues: ['page not found'] })
    expect(await stored()).toEqual(before)
  })
})

describe('AI edit', () => {
  const answer = (ops: object[]) =>
    env.propose.mockResolvedValue({ ok: true, mode: 'sandbox', fallbackReason: 'missing_key', proposal: { ops, summary: 'Done' } })
  const ask = async (page: PageData) => aiProposeAction(page, 'Make it better', 'en', shop.pageId)
  const at = (n: number, place: string) => `/content/${n}/props/items/${place}`

  it('proposes new words beside a fact, which can then be saved', async () => {
    const before = await stored()
    answer(LISTS.map((list, n) => ({ op: 'replace', path: at(n, `0/${wordsOf(list)}`), value: `Said anew ${n}` })))
    const result = await ask(before.page)
    expect(result).toMatchObject({ ok: true })
    if (!result.ok) return
    const wanted = changed(before.page, (items, list) => [{ ...items[0], [wordsOf(list)]: `Said anew ${LISTS.indexOf(list)}` }, ...items.slice(1)])
    expect(result.data).toEqual(wanted)
    expect(await stored()).toEqual(before)
    expect(await saveDraftAction(shop.pageId, 'en', before.version, result.data)).toMatchObject({ ok: true })
    expect((await stored()).page).toEqual(wanted)
  })

  it('may put the entries in another order', async () => {
    const before = await stored()
    answer(LISTS.map((_list, n) => ({ op: 'move', from: at(n, '0'), path: at(n, '2') })))
    const result = await ask(before.page)
    expect(result).toMatchObject({ ok: true })
    if (result.ok) expect(result.data).toEqual(changed(before.page, ([a, b, c]) => [b as Entry, c as Entry, a as Entry]))
  })

  it.each([
    // the merchant may, the AI may not
    ['to delete an entry with its fact', (n: number) => [{ op: 'remove', path: at(n, '0') }]],
    ['words for the fact', (n: number, list: FactList) => [{ op: 'replace', path: at(n, `0/${factOf(list)}`), value: words(list) }]],
    [
      'a second copy of the fact in an entry that had none',
      (n: number, list: FactList, page: PageData) => [{ op: 'replace', path: at(n, `2/${factOf(list)}`), value: entriesOf(page, n)[0]?.[factOf(list)] }],
    ],
    [
      'another order that hides words for the fact',
      (n: number, list: FactList) => [
        { op: 'move', from: at(n, '0'), path: at(n, '2') },
        { op: 'replace', path: at(n, `2/${factOf(list)}`), value: words(list) },
      ],
    ],
  ] as const)('may not propose %s', async (_what, ops) => {
    const before = await stored()
    for (const [n, list] of LISTS.entries()) {
      answer(ops(n, list, before.page) as object[])
      expect(await ask(before.page)).toMatchObject({ ok: false, issues: [expect.stringMatching(/fact/i)] })
    }
    expect(await stored()).toEqual(before)
  })
})

describe('preview', () => {
  it('is stored and drawn with the new words beside the fact', async () => {
    const before = await stored()
    const next = changed(before.page, ALLOWED['another order with new words'] as Change)
    expect(await saveDraftAction(shop.pageId, 'en', before.version, next, true)).toMatchObject({ ok: true })
    const drawn = await previewAction(next, 'en', undefined, shop.pageId, before.version + 1)
    expect(drawn).toMatchObject({ ok: true })
    for (const one of ['Said anew 0', 'Said anew 2', ...WORDS]) expect(JSON.stringify(drawn)).toContain(one)
  })

  it.each(Object.entries(REFUSED))('refuses %s, and keeps the draft', async (_what, change) => {
    const before = await stored()
    expect(await saveDraftAction(shop.pageId, 'en', before.version, changed(before.page, change, [1]), true)).toMatchObject({ ok: false })
    expect(await stored()).toEqual(before)
  })
})

describe('publish', () => {
  const files = new Map<string, string>()
  const release = async (page: unknown) => {
    files.clear()
    const storefrontTarget = {
      siteEngine: {
        validatePlatformSubdomain: (label: string) => ({ allowed: true, normalizedLabel: label }),
        allocatePlatformSubdomain: (_tenant: string, label: string) => `${label}.sites.neutral-host.test`,
        publishStaticRelease: async (input: { releaseId: string; files: Record<string, { content: unknown }> }) => {
          for (const [path, file] of Object.entries(input.files)) files.set(path, String(file.content))
          return { storagePrefix: `releases/${input.releaseId}` }
        },
      },
    } as unknown as StorefrontPublishTarget
    const target = { siteId: shop.siteId, pageId: shop.pageId, expectedDraftVersion: (await stored()).version }
    return runPublishRelease(page, 'en', { target, storefrontTarget })
  }

  it('puts the new words, the new order and the fact on the page buyers get, and not the deleted entry', async () => {
    const before = await stored()
    const next = changed(before.page, ALLOWED['an entry with a fact deleted, and the others edited'] as Change)
    expect(await saveDraftAction(shop.pageId, 'en', before.version, next)).toMatchObject({ ok: true })
    expect(await release((await stored()).page)).toMatchObject({ ok: true })
    const html = files.get('index.html') ?? ''
    expect(html).toContain('Said anew 0')
    expect(html).toContain(WORDS[1])
    expect(html).not.toContain(WORDS[0])
    expect(html).not.toContain('Ambertitle')
  })

  it('asks to save first when only other words of the list were changed, and does not speak of facts', async () => {
    const { page } = await stored()
    const answer = await release(changed(page, ALLOWED['the other words of every entry'] as Change))
    expect(answer).toMatchObject({ ok: false, code: 'conflict' })
    expect(JSON.stringify(answer)).not.toMatch(/fact/i)
    expect(files.size).toBe(0)
  })

  it.each(Object.entries(REFUSED))('refuses %s, and nothing goes live', async (_what, change) => {
    const before = await stored()
    expect(await release(changed(before.page, change, [0]))).toMatchObject({ ok: false, code: 'validation_failed', issues: [expect.stringMatching(/fact/i)] })
    expect(files.size).toBe(0)
    expect(await stored()).toEqual(before)
  })

  it('the check before publishing takes the one and refuses the other', async () => {
    const { page } = await stored()
    for (const change of Object.values(ALLOWED)) expect(await preflightEditorPublish(shop.owner, changed(page, change), 'en')).toMatchObject({ ok: true })
    for (const change of Object.values(REFUSED))
      expect(await preflightEditorPublish(shop.owner, changed(page, change, [0]), 'en')).toMatchObject({
        ok: false,
        issues: [expect.stringMatching(/fact/i)],
      })
  })
})
