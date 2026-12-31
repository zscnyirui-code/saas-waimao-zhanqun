// @vitest-environment happy-dom
// PR #2299, review round 1, R2: a picked colour is never lost and never shown wrongly. What the editor asked the site before a
// colour was picked or stored says nothing about it, however late the answer comes; and whatever is done next, the colour is
// stored first. Real editor, server functions, routes and tables; the test only decides when an answer arrives.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { letReadsAnswer, reads, readsAreIn, resetReads } from './c3-pr2299-review1-reads.ts'
import {
  closeDb,
  eventually,
  GOOD,
  join,
  MAIN,
  newShop,
  OTHER,
  onCanvas,
  openDb,
  openShop,
  painted,
  pick,
  press,
  preview,
  type Shop,
  said,
  serveRoutes,
  showColours,
  showLooks,
  storedColours,
  storeElsewhere,
  THIRD,
  withoutPause,
  words,
} from './c3-pr2299-review1-shop.ts'
import { click, closeEditor, loadParts, settle, tool } from './c3-pr2299-window.ts'

const env = vi.hoisted(() => ({
  session: { tenantId: '', userId: '' },
  getDb: vi.fn(),
  save: vi.fn(),
  realSave: null as null | ((...args: unknown[]) => Promise<unknown>),
}))
vi.mock('@/server/db', () => ({ getDb: env.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => env.session, requireSession: async () => env.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en', getTranslations: async () => (key: string) => key }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }) }))
vi.mock('@/app/editor/actions', async (original) => {
  const real = await original<typeof import('@/app/editor/actions')>()
  const { answered } = await import('./c3-pr2299-review1-reads.ts')
  env.realSave = real.saveThemeAction as never
  return { ...real, saveThemeAction: env.save, loadThemeAction: (...args: []) => answered(() => real.loadThemeAction(...args)) }
})
vi.mock('@/app/editor/publish-action', () => ({ publishReleaseAction: vi.fn() }))

const shopWith = async (slug: string, primary?: string) => {
  const shop = await newShop(slug)
  env.session = shop.owner
  if (primary) await storeElsewhere(shop, { primary })
  return shop
}
const isStored = (shop: Shop, primary: string) => async () => (await storedColours(shop)).primary === primary
/** Some time later the swatch, the page and the site have one and the same colour, and nobody was told otherwise */
const agree = async (shop: Shop, primary: string) => {
  await settle(300)
  await settle(1_200)
  expect({ stored: (await storedColours(shop)).primary, swatch: painted(MAIN), canvas: onCanvas() }).toEqual({
    stored: primary,
    swatch: primary,
    canvas: primary,
  })
  for (const wrong of [words.themeConflict, words.themeSaveFailed]) expect(said()).not.toContain(wrong)
}
const closeSheet = async () => {
  await click([...document.querySelectorAll('[data-slot="sheet-content"] > button')].at(-1))
  await eventually(() => document.querySelector('[data-slot="sheet-content"][data-state="open"]') === null, 'closing the sheet')
}

beforeAll(async () => {
  env.getDb.mockResolvedValue(await openDb())
  await loadParts()
}, 120_000)
beforeEach(async () => {
  env.save.mockReset().mockImplementation((...args) => env.realSave?.(...args))
  await serveRoutes()
})
afterEach(async () => {
  resetReads()
  await closeEditor()
  vi.unstubAllGlobals()
})
afterAll(closeDb)

describe('an answer that was asked for before the pick', () => {
  const answersLate = async (shop: Shop, when: string) => {
    reads.holding = false
    await pick(MAIN, GOOD)
    if (when === 'after') await eventually(isStored(shop, GOOD), 'storing the colour')
    await vi.waitUntil(readsAreIn, { timeout: 5_000 })
    letReadsAnswer()
    await eventually(isStored(shop, GOOD), 'storing the colour')
    await agree(shop, GOOD)
    expect(env.save).toHaveBeenCalledTimes(1)
  }
  it.each(['before', 'after'])(
    'and comes %s the save changes nothing: the editor has just been opened',
    async (when) => {
      const shop = await shopWith(`late-open-${when}`, OTHER)
      reads.holding = true
      await openShop(shop)
      await showColours()
      await answersLate(shop, when)
    },
    60_000,
  )

  it.each(['before', 'after'])(
    'and comes %s the save changes nothing: the sheet of a tablet is opened again',
    async (when) => {
      const shop = await shopWith(`late-sheet-${when}`, OTHER)
      await openShop(shop, { width: 900 })
      await showLooks()
      await closeSheet()
      reads.holding = true
      await showColours()
      expect(painted(MAIN)).toBe(OTHER)
      await answersLate(shop, when)
    },
    60_000,
  )
})

it('a second colour picked while the first is being stored is the one that stays', async () => {
  const shop = await shopWith('colour-twice')
  await openShop(shop)
  await showLooks()
  let answer = () => {}
  env.save.mockImplementationOnce(async (...args) => {
    const result = await env.realSave?.(...args)
    await new Promise<void>((go) => {
      answer = go
    })
    return result
  })
  await pick(MAIN, GOOD)
  await eventually(isStored(shop, GOOD), 'storing the first colour')
  await pick(MAIN, OTHER)
  answer()
  await eventually(isStored(shop, OTHER), 'storing the second colour')
  await agree(shop, OTHER)
}, 60_000)

describe('a colour is stored before', () => {
  it('the advanced editor opens, which shows it', async () => {
    const shop = await shopWith('flush-advanced', OTHER)
    await openShop(shop)
    await showLooks()
    withoutPause()
    await pick(MAIN, GOOD)
    await press('advanced')
    await eventually(isStored(shop, GOOD), 'storing the colour')
    const field = () => document.querySelector<HTMLInputElement>('#theme-color-primary:not(:disabled)')?.value.toLowerCase()
    await eventually(() => field() !== undefined, 'showing the advanced colours')
    await settle(300)
    expect(field()).toBe(GOOD)
    vi.unstubAllGlobals()
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    await serveRoutes()
    await click(document.querySelector('[data-editor-easy]'))
    await settle(200)
    await showLooks()
    await agree(shop, GOOD)
  }, 60_000)

  it('the sheet of a tablet closes', async () => {
    const shop = await shopWith('flush-sheet', OTHER)
    await openShop(shop, { width: 900 })
    await showLooks()
    withoutPause()
    await pick(MAIN, GOOD)
    await closeSheet()
    await eventually(isStored(shop, GOOD), 'storing the colour')
    expect(onCanvas()).toBe(GOOD)
  }, 60_000)

  it('the sheet closes, also when it is opened again at once', async () => {
    const shop = await shopWith('flush-again', OTHER)
    await openShop(shop, { width: 900 })
    await showLooks()
    await pick(MAIN, GOOD)
    await closeSheet()
    // one press opens it; another one would close it again
    await tool('style')
    await eventually(() => painted(MAIN) === GOOD, 'showing the colour in the sheet')
    await eventually(isStored(shop, GOOD), 'storing the colour')
    await eventually(() => document.querySelector('[data-slot="sheet-content"][data-state="open"] [data-theme-id]') !== null, 'showing the looks')
    await agree(shop, GOOD)
  }, 60_000)

  it('the preview, which shows it', async () => {
    const shop = await shopWith('flush-preview', OTHER)
    await openShop(shop)
    await showLooks()
    withoutPause()
    await pick(MAIN, GOOD)
    expect((await preview()).primary).toBe(GOOD)
    expect(await storedColours(shop)).toEqual({ primary: GOOD })
  }, 60_000)

  it('leaving', async () => {
    const shop = await shopWith('flush-leave', OTHER)
    const left: unknown[] = []
    await openShop(shop, { props: { onLeaveEditor: () => void left.push(env.save.mock.settledResults.length) } })
    await showLooks()
    withoutPause()
    await pick(MAIN, GOOD)
    await press('close')
    await eventually(() => left.length > 0, 'leaving')
    expect(left).toEqual([1])
    expect(await storedColours(shop)).toEqual({ primary: GOOD })
  }, 60_000)
})

describe('a change somebody else really made', () => {
  it('after a save of our own is not written over, and is said', async () => {
    const shop = await shopWith('conflict-own')
    const colleague = await join(shop.slug, 'ADMIN')
    await openShop(shop)
    await showLooks()
    await pick(MAIN, GOOD)
    await eventually(isStored(shop, GOOD), 'storing the colour')
    await settle(300)
    await storeElsewhere(shop, { primary: OTHER }, colleague)
    await pick(MAIN, THIRD)
    await eventually(() => said().includes(words.themeConflict), 'saying that someone else changed the colours')
    expect(await storedColours(shop)).toEqual({ primary: OTHER })
  }, 60_000)

  it('while an old answer is still on its way is not hidden by it', async () => {
    const shop = await shopWith('conflict-late')
    const colleague = await join(shop.slug, 'ADMIN')
    await openShop(shop, { width: 900 })
    await showLooks()
    await closeSheet()
    reads.holding = true
    await showColours()
    reads.holding = false
    await vi.waitUntil(readsAreIn, { timeout: 5_000 })
    await storeElsewhere(shop, { primary: OTHER }, colleague)
    await pick(MAIN, GOOD)
    letReadsAnswer()
    await eventually(() => said().includes(words.themeConflict), 'saying that someone else changed the colours')
    expect(await storedColours(shop)).toEqual({ primary: OTHER })
  }, 60_000)
})
